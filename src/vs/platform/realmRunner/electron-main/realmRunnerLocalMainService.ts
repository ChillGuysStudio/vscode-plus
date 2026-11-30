/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChildProcess, spawn } from 'child_process';
import { existsSync } from 'fs';
import * as fs from 'fs/promises';
import * as https from 'https';
import * as os from 'os';
import * as path from 'path';
import { Disposable } from '../../../base/common/lifecycle.js';
import { ILocalAgentInfo, ILocalJob, ILocalRunOptions, ILocalSetupOptions, ILocalStatus, IRealmRunnerLocalService, LocalAgent } from '../common/realmRunnerLocal.js';

const DEFAULT_PROMPT = 'Complete the Lean exercises in the input. If it is a Lean file, replace every `sorry` with a correct definition or proof without changing any statement, so the file compiles with no errors, no `sorry`, and every `#guard` passes. If it is anything else (PDF, text, image), formalize its exercises in Lean 4 with Mathlib and solve them.';
const DEFAULT_REPO = 'git@github.com:MaxNoragami/realm-runner.git';
const DEFAULT_REPO_HTTPS = 'https://github.com/MaxNoragami/realm-runner.git';
const DEFAULT_TEMPLATE = 'acm-midterm2';
const DEFAULT_AGY_MODEL = 'gemini-4-neon-high';
const DEFAULT_OPENCODE_MODEL = 'opencode/deepseek-v4.1-flash-free';

const AGY_SEED_FILES = ['settings.json', 'installation_id', 'jetski_state.pbtxt'];

const NETWORK_ERR_RE = /enotfound|eai_again|econnreset|econnrefused|etimedout|ehostunreach|enetunreach|fetch failed|network|offline|unavailable|socket hang up|stream disconnected|connection reset|timed out|tls|502|503|504/i;

const WATCHDOG_SCRIPT = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const cmd = process.argv[2];
const activeFile = path.join(__dirname, '.rr-active');
const doneFile = path.join(__dirname, '.rr-done');
if (cmd === 'start') {
	fs.writeFileSync(activeFile, String(Date.now()));
	try { fs.unlinkSync(doneFile); } catch {}
} else if (cmd === 'stop') {
	fs.writeFileSync(doneFile, String(Date.now()));
	try { fs.unlinkSync(activeFile); } catch {}
}
`;

function sleep(ms: number): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, ms));
}

function defaultLocalDir(): string {
	const home = os.homedir();
	if (process.platform === 'darwin') {
		return path.join(home, 'Library', 'Application Support', 'realm-runner-local');
	}
	if (process.platform === 'win32') {
		return path.join(process.env['LOCALAPPDATA'] || path.join(home, 'AppData', 'Local'), 'realm-runner-local');
	}
	return path.join(process.env['XDG_DATA_HOME'] || path.join(home, '.local', 'share'), 'realm-runner-local');
}

function resolveLocalDir(custom?: string): string {
	const trimmed = custom?.trim();
	if (!trimmed) {
		return defaultLocalDir();
	}
	if (trimmed === '~' || trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
		return path.join(os.homedir(), trimmed.slice(2));
	}
	return path.resolve(trimmed);
}

function enrichedPath(): string {
	const home = os.homedir();
	const sep = process.platform === 'win32' ? ';' : ':';
	const extra = process.platform === 'win32'
		? [
			path.join(home, '.elan', 'bin'),
			path.join(home, '.local', 'bin'),
			path.join(home, '.bun', 'bin'),
			path.join(home, '.opencode', 'bin'),
		]
		: [
			path.join(home, '.elan', 'bin'),
			path.join(home, '.local', 'bin'),
			path.join(home, '.bun', 'bin'),
			path.join(home, '.opencode', 'bin'),
			'/opt/homebrew/bin',
			'/usr/local/bin',
		];
	const existing = (process.env['PATH'] || '').split(sep).filter(Boolean);
	const merged = [...extra.filter(p => !existing.includes(p)), ...existing];
	return merged.join(sep);
}

function checkOnline(): Promise<boolean> {
	return new Promise(resolve => {
		const req = https.request('https://www.google.com/generate_204', { method: 'HEAD', timeout: 4000 }, res => {
			res.resume();
			resolve(true);
		});
		req.on('error', () => resolve(false));
		req.on('timeout', () => {
			req.destroy();
			resolve(false);
		});
		req.end();
	});
}

function spawnCapture(cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; onChild?: (child: ChildProcess) => void; onOutput?: () => void } = {}): Promise<{ code: number; out: string; err: string }> {
	return new Promise((resolve, reject) => {
		const env: NodeJS.ProcessEnv = { ...process.env, PATH: enrichedPath(), ...opts.env };
		const child = spawn(cmd, args, {
			cwd: opts.cwd,
			env,
			stdio: ['ignore', 'pipe', 'pipe'],
			windowsHide: true,
		});
		opts.onChild?.(child);
		let out = '';
		let err = '';
		child.stdout?.on('data', (d: Buffer) => {
			opts.onOutput?.();
			out += d.toString();
			if (out.length > 100_000) {
				out = out.slice(-50_000);
			}
		});
		child.stderr?.on('data', (d: Buffer) => {
			opts.onOutput?.();
			err += d.toString();
			if (err.length > 100_000) {
				err = err.slice(-50_000);
			}
		});
		child.on('error', reject);
		child.on('close', code => resolve({ code: code ?? 1, out, err }));
	});
}

function buildAgentsMd(outputFile: string): string {
	return `# Local Lean Runner Instructions

## Watchdog Control (IMPORTANT)
- A local watchdog tracks whether this task is still active so that if Wi-Fi drops, it automatically resumes you with \`continue\` once connectivity returns.
- When you first receive a new prompt, make sure the watchdog is active by running:
  \`node .rr-watchdog.mjs start\`
- **Only when you have completely finished** solving, verifying with \`lake env lean\`, and writing the final result to \`${outputFile}\`, stop the watchdog by running:
  \`node .rr-watchdog.mjs stop\`
- Never run \`node .rr-watchdog.mjs stop\` while work or compilation checks remain incomplete.

## Lean Exercise Rules
- Change only the \`sorry\`s: keep imports, namespaces, statements, signatures, names, comments, and \`#guard\` lines character-for-character identical.
- Read and follow every comment/hint/ban in the input file.
- Read \`References/README.md\` first and use only definitions, tactics, lemmas, and style covered by \`References/\`.
- Verify compilation locally with \`lake env lean <file>\`.
- Write the final verified \`.lean\` file to \`${outputFile}\` (overwriting it completely).
`;
}

function buildLocalPrompt(instruction: string, targetFile: string, outputFile: string): string {
	return `${instruction || DEFAULT_PROMPT}

## Local Task

Target file in this Lean 4 project (already has Mathlib built):
- ${targetFile}

Check compilation with:
  lake env lean ${targetFile}

## Watchdog
1. First, ensure the watchdog is active:
   node .rr-watchdog.mjs start
2. Work directly in \`${targetFile}\` inside this session copy and test it with \`lake env lean ${targetFile}\`.
3. Follow all rules in \`AGENTS.md\` and \`References/README.md\` (change only the \`sorry\`s, follow hints/bans, use course references).
4. Once \`${targetFile}\` compiles with no errors and no \`sorry\` (or after your best effort), copy/write the complete final file to:
   ${outputFile}
5. Immediately after writing \`${outputFile}\`, stop the watchdog so it knows you are done:
   node .rr-watchdog.mjs stop`;
}

export class RealmRunnerLocalMainService extends Disposable implements IRealmRunnerLocalService {

	private settingUp = false;
	private setupStage: string | null = null;
	private setupStarted: number | null = null;
	private setupError: string | null = null;

	private runGen = 0;
	private activeChild: ChildProcess | undefined;
	private activeJob: ILocalJob | null = null;
	private sessionHasConvo: Record<LocalAgent, boolean> = { agy: false, opencode: false };
	private modelCache: Partial<Record<LocalAgent, { at: number; info: ILocalAgentInfo }>> = {};

	override dispose(): void {
		this.killActive();
		super.dispose();
	}

	private killActive(): void {
		this.runGen++;
		if (this.activeChild) {
			try {
				this.activeChild.kill('SIGTERM');
			} catch {
				// ignore
			}
			this.activeChild = undefined;
		}
		this.activeJob = null;
	}

	private templateDir(root: string): string {
		return path.join(root, 'template');
	}

	private sessionDir(root: string): string {
		return path.join(root, 'session');
	}

	private outputFilePath(root: string): string {
		return path.join(root, 'output.lean');
	}

	private historyDir(root: string): string {
		return path.join(root, 'history');
	}

	private jobsFilePath(root: string): string {
		return path.join(this.historyDir(root), 'jobs.json');
	}

	private async loadJobs(root: string): Promise<ILocalJob[]> {
		try {
			const raw = await fs.readFile(this.jobsFilePath(root), 'utf8');
			const parsed = JSON.parse(raw);
			return Array.isArray(parsed) ? parsed as ILocalJob[] : [];
		} catch {
			return [];
		}
	}

	private async saveJobs(root: string, jobs: ILocalJob[]): Promise<void> {
		await fs.mkdir(this.historyDir(root), { recursive: true });
		await fs.writeFile(this.jobsFilePath(root), JSON.stringify(jobs.slice(0, 30), null, 2), 'utf8');
	}

	private async upsertJob(root: string, job: ILocalJob): Promise<void> {
		const jobs = await this.loadJobs(root);
		const idx = jobs.findIndex(j => j.id === job.id);
		if (idx >= 0) {
			jobs[idx] = job;
		} else {
			jobs.unshift(job);
		}
		await this.saveJobs(root, jobs);
	}

	private isInitialized(root: string): boolean {
		return existsSync(path.join(this.templateDir(root), '.setup-done'));
	}

	async getStatus(localDir?: string): Promise<ILocalStatus> {
		const root = resolveLocalDir(localDir);
		const jobs = await this.loadJobs(root);
		return {
			initialized: this.isInitialized(root),
			settingUp: this.settingUp,
			setupStage: this.setupStage,
			setupStarted: this.setupStarted,
			setupError: this.setupError,
			activeJob: this.activeJob,
			jobs,
			defaultPrompt: DEFAULT_PROMPT,
		};
	}

	private async createFreshSession(root: string): Promise<string> {
		const tpl = this.templateDir(root);
		const sess = this.sessionDir(root);
		await fs.rm(sess, { recursive: true, force: true });
		await fs.mkdir(path.join(sess, '.lake'), { recursive: true });

		const entries = await fs.readdir(tpl);
		for (const entry of entries) {
			if (entry === '.lake' || entry === 'References' || entry === '.setup-done') {
				continue;
			}
			await fs.cp(path.join(tpl, entry), path.join(sess, entry), { recursive: true });
		}

		const tplLake = path.join(tpl, '.lake');
		if (existsSync(tplLake)) {
			for (const entry of await fs.readdir(tplLake)) {
				if (entry === 'packages') {
					continue;
				}
				await fs.cp(path.join(tplLake, entry), path.join(sess, '.lake', entry), { recursive: true });
			}
			const sharedPackages = path.join(tplLake, 'packages');
			if (existsSync(sharedPackages)) {
				await fs.symlink(sharedPackages, path.join(sess, '.lake', 'packages'), process.platform === 'win32' ? 'junction' : 'dir');
			}
		}

		const tplRefs = path.join(tpl, 'References');
		if (existsSync(tplRefs)) {
			await fs.symlink(tplRefs, path.join(sess, 'References'), process.platform === 'win32' ? 'junction' : 'dir');
		}

		await fs.writeFile(path.join(sess, '.rr-watchdog.mjs'), WATCHDOG_SCRIPT, 'utf8');
		await fs.writeFile(path.join(sess, 'AGENTS.md'), buildAgentsMd(this.outputFilePath(root)), 'utf8');
		this.sessionHasConvo = { agy: false, opencode: false };
		return sess;
	}

	async setup(options: ILocalSetupOptions): Promise<void> {
		if (this.settingUp) {
			return;
		}
		const root = resolveLocalDir(options.localDir);
		const repoUrl = options.repoUrl?.trim() || DEFAULT_REPO;
		const templateName = options.templateName?.trim() || DEFAULT_TEMPLATE;

		this.settingUp = true;
		this.setupStage = 'cloning template & references';
		this.setupStarted = Date.now();
		this.setupError = null;

		void this.runSetup(root, repoUrl, templateName);
	}

	private async runSetup(root: string, repoUrl: string, templateName: string): Promise<void> {
		const tmpDir = path.join(root, `.setup-tmp-${Date.now()}`);
		try {
			await fs.mkdir(root, { recursive: true });
			let srcRoot: string;

			if (existsSync(repoUrl)) {
				srcRoot = repoUrl;
			} else {
				await fs.rm(tmpDir, { recursive: true, force: true });
				let res = await spawnCapture('git', ['clone', '--depth', '1', repoUrl, tmpDir]);
				if (res.code !== 0 && repoUrl === DEFAULT_REPO) {
					res = await spawnCapture('git', ['clone', '--depth', '1', DEFAULT_REPO_HTTPS, tmpDir]);
				}
				if (res.code !== 0) {
					throw new Error(`git clone failed: ${(res.err || res.out).trim().slice(0, 300)}`);
				}
				srcRoot = tmpDir;
			}

			const srcTemplate = path.join(srcRoot, 'templates', templateName);
			if (!existsSync(srcTemplate)) {
				throw new Error(`template not found: templates/${templateName}`);
			}

			this.setupStage = 'copying template & references';
			const tpl = this.templateDir(root);
			const existingPackages = path.join(tpl, '.lake', 'packages');
			const savedPackages = path.join(root, `.saved-packages-${Date.now()}`);
			const hadPackages = existsSync(existingPackages);
			if (hadPackages) {
				await fs.rename(existingPackages, savedPackages);
			}
			await fs.rm(tpl, { recursive: true, force: true });
			await fs.cp(srcTemplate, tpl, { recursive: true });
			if (hadPackages) {
				await fs.mkdir(path.join(tpl, '.lake'), { recursive: true });
				await fs.rm(existingPackages, { recursive: true, force: true });
				await fs.rename(savedPackages, existingPackages);
			}

			const srcRefs = path.join(srcRoot, 'references');
			if (existsSync(srcRefs)) {
				await fs.cp(srcRefs, path.join(tpl, 'References'), { recursive: true });
			}

			this.setupStage = 'downloading Mathlib cache';
			const cacheRes = await spawnCapture('lake', ['exe', 'cache', 'get'], { cwd: tpl });
			if (cacheRes.code !== 0) {
				throw new Error(`lake exe cache get failed: ${(cacheRes.err || cacheRes.out).trim().slice(0, 300)}`);
			}

			this.setupStage = 'building Lean project';
			const buildRes = await spawnCapture('lake', ['build'], { cwd: tpl });
			if (buildRes.code !== 0) {
				throw new Error(`lake build failed: ${(buildRes.err || buildRes.out).trim().slice(0, 300)}`);
			}

			await fs.writeFile(path.join(tpl, '.setup-done'), new Date().toISOString(), 'utf8');

			this.setupStage = 'creating session copy';
			await this.createFreshSession(root);
			this.setupStage = null;
			this.setupError = null;
		} catch (e) {
			this.setupError = e instanceof Error ? e.message : String(e);
			this.setupStage = null;
		} finally {
			await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
			this.settingUp = false;
		}
	}

	private async seedAgyHome(agyHome: string): Promise<NodeJS.ProcessEnv> {
		const dst = path.join(agyHome, '.gemini', 'antigravity-cli');
		await fs.mkdir(dst, { recursive: true });
		const src = path.join(os.homedir(), '.gemini', 'antigravity-cli');
		for (const f of AGY_SEED_FILES) {
			const srcFile = path.join(src, f);
			const dstFile = path.join(dst, f);
			if (existsSync(srcFile) && !existsSync(dstFile)) {
				await fs.copyFile(srcFile, dstFile);
			}
		}
		return {
			HOME: agyHome,
			USERPROFILE: agyHome,
			AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
		};
	}

	private async prepareOpencodeHome(ocHome: string, model: string): Promise<NodeJS.ProcessEnv> {
		const dirs = {
			config: path.join(ocHome, 'config'),
			data: path.join(ocHome, 'data'),
			cache: path.join(ocHome, 'cache'),
			state: path.join(ocHome, 'state'),
		};
		await fs.mkdir(path.join(dirs.config, 'opencode'), { recursive: true });
		await fs.mkdir(path.join(dirs.data, 'opencode'), { recursive: true });
		await fs.mkdir(dirs.cache, { recursive: true });
		await fs.mkdir(dirs.state, { recursive: true });

		let shared: Record<string, unknown> = {};
		const userCfg = path.join(process.env['XDG_CONFIG_HOME'] || path.join(os.homedir(), '.config'), 'opencode', 'opencode.json');
		if (existsSync(userCfg)) {
			try {
				shared = JSON.parse(await fs.readFile(userCfg, 'utf8'));
			} catch {
				shared = {};
			}
		}
		const settings = {
			$schema: 'https://opencode.ai/config.json',
			model: model || DEFAULT_OPENCODE_MODEL,
			autoupdate: false,
			share: 'disabled',
			...(shared['provider'] ? { provider: shared['provider'] } : {}),
			...(shared['plugin'] ? { plugin: shared['plugin'] } : {}),
			permission: { edit: 'allow', bash: 'allow', webfetch: 'allow', external_directory: 'allow', doom_loop: 'allow' },
		};
		await fs.writeFile(path.join(dirs.config, 'opencode', 'opencode.json'), JSON.stringify(settings, null, 2), 'utf8');

		const userAuth = path.join(process.env['XDG_DATA_HOME'] || path.join(os.homedir(), '.local', 'share'), 'opencode', 'auth.json');
		const dstAuth = path.join(dirs.data, 'opencode', 'auth.json');
		if (existsSync(userAuth) && !existsSync(dstAuth)) {
			await fs.copyFile(userAuth, dstAuth);
		}

		return {
			HOME: ocHome,
			USERPROFILE: ocHome,
			XDG_CONFIG_HOME: dirs.config,
			XDG_DATA_HOME: dirs.data,
			XDG_CACHE_HOME: dirs.cache,
			XDG_STATE_HOME: dirs.state,
		};
	}

	async listAgents(localDir?: string): Promise<ILocalAgentInfo[]> {
		const root = resolveLocalDir(localDir);
		const now = Date.now();
		const loadOne = async (id: LocalAgent): Promise<ILocalAgentInfo> => {
			const cached = this.modelCache[id];
			if (cached && now - cached.at < 10 * 60_000) {
				return cached.info;
			}
			const fallbackDefault = id === 'agy' ? DEFAULT_AGY_MODEL : DEFAULT_OPENCODE_MODEL;
			try {
				if (id === 'agy') {
					const probeHome = path.join(root, '.probe-agy');
					const env = await this.seedAgyHome(probeHome);
					const res = await spawnCapture('agy', ['models'], { env });
					if (res.code !== 0 || /Authentication required/i.test(res.out + res.err)) {
						throw new Error((res.err || res.out || 'agy models failed').trim().slice(0, 200));
					}
					const models = res.out
						.split('\n')
						.map(l => l.split('\t')[0].trim())
						.filter(m => /^[a-z0-9][\w.-]+$/.test(m));
					const info: ILocalAgentInfo = { id, name: 'agy', models, default: fallbackDefault };
					this.modelCache[id] = { at: now, info };
					return info;
				} else {
					const res = await spawnCapture('opencode', ['models']);
					if (res.code !== 0) {
						throw new Error((res.err || res.out || 'opencode models failed').trim().slice(0, 200));
					}
					const models = res.out
						.split('\n')
						.map(l => l.trim())
						.filter(m => /^[\w.-]+\/\S+$/.test(m));
					const info: ILocalAgentInfo = { id, name: 'opencode', models, default: fallbackDefault };
					this.modelCache[id] = { at: now, info };
					return info;
				}
			} catch (e) {
				return {
					id,
					name: id,
					models: [],
					default: fallbackDefault,
					error: `couldn't list models: ${e instanceof Error ? e.message : String(e)}`,
				};
			}
		};
		return Promise.all([loadOne('agy'), loadOne('opencode')]);
	}

	async sendFile(options: ILocalRunOptions): Promise<ILocalJob> {
		const root = resolveLocalDir(options.localDir);
		if (!this.isInitialized(root)) {
			throw new Error('run Setup locally first');
		}
		this.killActive();
		const gen = this.runGen;

		const sess = this.sessionDir(root);
		if (!existsSync(path.join(sess, '.lake'))) {
			await this.createFreshSession(root);
		}

		// Ensure AGENTS.md and watchdog script are always up to date
		const outputFile = this.outputFilePath(root);
		await fs.writeFile(path.join(sess, '.rr-watchdog.mjs'), WATCHDOG_SCRIPT, 'utf8');
		await fs.writeFile(path.join(sess, 'AGENTS.md'), buildAgentsMd(outputFile), 'utf8');

		// Write editor file content into the session project copy
		const safeName = options.fileName.replace(/[\\/]/g, '_').trim() || 'Solution.lean';
		const targetRel = await this.resolveTargetFile(sess, safeName);
		await fs.writeFile(path.join(sess, targetRel), options.content, 'utf8');

		// Start watchdog state before launching agent
		await fs.writeFile(path.join(sess, '.rr-active'), String(Date.now()), 'utf8');
		await fs.rm(path.join(sess, '.rr-done'), { force: true });

		const job: ILocalJob = {
			id: `local-${Date.now()}`,
			name: safeName,
			state: 'running',
			created: Date.now(),
			finished: null,
			outputPath: null,
			error: null,
		};
		this.activeJob = job;
		await this.upsertJob(root, job);

		const prompt = buildLocalPrompt(options.instruction, targetRel, outputFile);
		const model = options.model.trim() || (options.agent === 'agy' ? DEFAULT_AGY_MODEL : DEFAULT_OPENCODE_MODEL);
		void this.runAgentLoop(root, sess, targetRel, outputFile, job, options.agent, model, prompt, gen);
		return job;
	}

	private async resolveTargetFile(sess: string, fileName: string): Promise<string> {
		if (existsSync(path.join(sess, fileName))) {
			return fileName;
		}
		// If the template has a single top-level .lean file (e.g. Midterm2.lean), replace it only if names match;
		// otherwise place the sent file at the project root so `lake env lean <fileName>` uses the project's Mathlib.
		return fileName;
	}

	private async getMtime(filePath: string): Promise<number> {
		try {
			return (await fs.stat(filePath)).mtimeMs;
		} catch {
			return 0;
		}
	}

	private async runAgentLoop(
		root: string,
		sess: string,
		targetRel: string,
		outputFile: string,
		initialJob: ILocalJob,
		agent: LocalAgent,
		model: string,
		initialPrompt: string,
		gen: number,
	): Promise<void> {
		let job = initialJob;
		const outputMtimeBefore = await this.getMtime(outputFile);
		const agyHome = path.join(sess, '.agy-home');
		const ocHome = path.join(sess, '.opencode-home');

		let firstTurn = true;
		let nonNetworkNudges = 0;

		const updateJob = async (patch: Partial<ILocalJob>) => {
			job = { ...job, ...patch };
			if (gen === this.runGen) {
				this.activeJob = job.state === 'done' || job.state === 'failed' ? null : job;
			}
			await this.upsertJob(root, job);
		};

		while (gen === this.runGen) {
			// If offline before spawning, wait until connection returns
			if (!(await checkOnline())) {
				if (gen !== this.runGen) {
					return;
				}
				await updateJob({ state: 'waiting_connection' });
				while (gen === this.runGen && !(await checkOnline())) {
					await sleep(5000);
				}
				if (gen !== this.runGen) {
					return;
				}
				await updateJob({ state: 'running' });
			}

			const turnPrompt = firstTurn ? initialPrompt : 'continue';
			const useContinue = !firstTurn || this.sessionHasConvo[agent];

			let lastOutputAt = Date.now();
			let sawOffline = false;
			let killedForReconnect = false;
			let turnRunning = true;

			const monitor = (async () => {
				while (turnRunning && gen === this.runGen) {
					await sleep(5000);
					if (!turnRunning || gen !== this.runGen) {
						return;
					}
					const online = await checkOnline();
					if (!turnRunning || gen !== this.runGen) {
						return;
					}
					if (!online) {
						sawOffline = true;
						if (job.state !== 'waiting_connection') {
							await updateJob({ state: 'waiting_connection' });
						}
					} else if (sawOffline) {
						// Wi-Fi came back after dropping mid-turn: give CLI a moment, then resume cleanly if stuck
						const reconnectedAt = Date.now();
						await sleep(6000);
						if (!turnRunning || gen !== this.runGen) {
							return;
						}
						if (existsSync(path.join(sess, '.rr-done'))) {
							return;
						}
						if (lastOutputAt < reconnectedAt && this.activeChild) {
							killedForReconnect = true;
							try {
								this.activeChild.kill('SIGTERM');
							} catch {
								// ignore
							}
							return;
						}
						sawOffline = false;
						if (job.state !== 'running') {
							await updateJob({ state: 'running' });
						}
					}
				}
			})();

			let res: { code: number; out: string; err: string };
			try {
				if (agent === 'agy') {
					const env = await this.seedAgyHome(agyHome);
					const argv = [
						...(useContinue ? ['--continue'] : []),
						'-p', turnPrompt,
						'--model', model,
						'--dangerously-skip-permissions',
						'--disable-slash-commands',
					];
					res = await spawnCapture('agy', argv, {
						cwd: sess,
						env,
						onChild: child => { this.activeChild = child; },
						onOutput: () => { lastOutputAt = Date.now(); },
					});
				} else {
					const env = await this.prepareOpencodeHome(ocHome, model);
					const argv = [
						'run',
						'--standalone',
						'--auto',
						'--format', 'json',
						'--model', model,
						...(useContinue ? ['--continue'] : []),
						turnPrompt,
					];
					res = await spawnCapture('opencode', argv, {
						cwd: sess,
						env,
						onChild: child => { this.activeChild = child; },
						onOutput: () => { lastOutputAt = Date.now(); },
					});
				}
			} catch (e) {
				turnRunning = false;
				await monitor;
				if (gen !== this.runGen) {
					return;
				}
				this.activeChild = undefined;
				const msg = e instanceof Error ? e.message : String(e);
				await updateJob({ state: 'failed', finished: Date.now(), error: msg });
				return;
			}

			turnRunning = false;
			await monitor;
			this.activeChild = undefined;
			if (gen !== this.runGen) {
				return;
			}

			this.sessionHasConvo[agent] = true;
			firstTurn = false;

			if (killedForReconnect) {
				await updateJob({ state: 'running' });
				continue;
			}

			const doneMarked = existsSync(path.join(sess, '.rr-done'));
			const outputMtimeAfter = await this.getMtime(outputFile);
			const outputUpdated = outputMtimeAfter > outputMtimeBefore && outputMtimeAfter > 0;

			if (doneMarked || (res.code === 0 && outputUpdated)) {
				// Ensure output.lean has the final solution (fall back to session target file if agent only edited in place)
				if (!outputUpdated && existsSync(path.join(sess, targetRel))) {
					await fs.copyFile(path.join(sess, targetRel), outputFile);
				}
				const archived = path.join(this.historyDir(root), `${job.id}.lean`);
				await fs.mkdir(this.historyDir(root), { recursive: true });
				if (existsSync(outputFile)) {
					await fs.copyFile(outputFile, archived);
				}
				await fs.rm(path.join(sess, '.rr-active'), { force: true });
				await updateJob({ state: 'done', finished: Date.now(), outputPath: existsSync(archived) ? archived : outputFile, error: null });
				return;
			}

			const combined = `${res.out}\n${res.err}`;
			const offline = !(await checkOnline());
			if (offline || NETWORK_ERR_RE.test(combined)) {
				await updateJob({ state: 'waiting_connection' });
				while (gen === this.runGen && !(await checkOnline())) {
					await sleep(5000);
				}
				if (gen !== this.runGen) {
					return;
				}
				await sleep(2000);
				await updateJob({ state: 'running' });
				continue;
			}

			if (/Authentication required/i.test(combined)) {
				await fs.rm(path.join(sess, '.rr-active'), { force: true });
				await updateJob({ state: 'failed', finished: Date.now(), error: `${agent} authentication required` });
				return;
			}

			// If watchdog is still active and agent exited with 0 without writing output, nudge once with "continue"
			if (res.code === 0 && existsSync(path.join(sess, '.rr-active')) && nonNetworkNudges < 2) {
				nonNetworkNudges++;
				await sleep(2000);
				continue;
			}

			// Genuine failure
			await fs.rm(path.join(sess, '.rr-active'), { force: true });
			const summary = this.extractFailureMessage(agent, res.out, res.err, res.code);
			await updateJob({ state: 'failed', finished: Date.now(), error: summary });
			return;
		}
	}

	private extractFailureMessage(agent: LocalAgent, out: string, err: string, code: number): string {
		if (agent === 'opencode') {
			for (const line of out.split('\n')) {
				try {
					const e = JSON.parse(line) as { type?: string; error?: unknown };
					if (e.type === 'error' && e.error) {
						return (typeof e.error === 'string' ? e.error : JSON.stringify(e.error)).slice(0, 500);
					}
				} catch {
					// ignore non-json line
				}
			}
		}
		const text = (err.trim() || out.trim() || `${agent} exited with code ${code}`);
		return text.slice(-500);
	}

	async resetSession(localDir?: string): Promise<void> {
		const root = resolveLocalDir(localDir);
		this.killActive();
		await fs.rm(this.outputFilePath(root), { force: true });
		await fs.rm(this.historyDir(root), { recursive: true, force: true });
		if (this.isInitialized(root)) {
			await this.createFreshSession(root);
		} else {
			await fs.rm(this.sessionDir(root), { recursive: true, force: true });
		}
		this.sessionHasConvo = { agy: false, opencode: false };
	}

	async readOutput(localDir?: string, jobId?: string): Promise<string | null> {
		const root = resolveLocalDir(localDir);
		if (jobId) {
			const archived = path.join(this.historyDir(root), `${jobId}.lean`);
			if (existsSync(archived)) {
				return fs.readFile(archived, 'utf8');
			}
		}
		const outFile = this.outputFilePath(root);
		if (existsSync(outFile)) {
			return fs.readFile(outFile, 'utf8');
		}
		return null;
	}
}
