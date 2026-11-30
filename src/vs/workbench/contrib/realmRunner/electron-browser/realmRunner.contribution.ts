/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { Disposable, markAsSingleton } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { basename } from '../../../../base/common/resources.js';
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { isCodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { EditorContextKeys } from '../../../../editor/common/editorContextKeys.js';
import { localize, localize2 } from '../../../../nls.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { MenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { Action2, MenuId, MenuItemAction, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, EditPresentationTypes, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { createDecorator, IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { ILocalJob, IRealmRunnerLocalService, REALM_RUNNER_LOCAL_CHANNEL } from '../../../../platform/realmRunner/common/realmRunnerLocal.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { RequestChannelClient } from '../../../../platform/request/common/requestIpc.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ResourceContextKey } from '../../../common/contextkeys.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
import { Agent, AgentInfo, AGENTS, ApiError, Gateway, Job, Links, Prefs, RealmRunnerApi, USER_RE } from '../common/realmRunnerApi.js';

type RunnerMode = 'remote' | 'local';

const KEY_SECRET = 'realmRunner.accessKey';
const BLANK_STATUS = '\u00A0\u00A0\u00A0\u00A0';
const NAMES: Record<Agent, string> = { agy: 'agy', opencode: 'opencode' };
const REALM_CATEGORY = localize2('realmRunner.category', 'Realm Runner');

const COMMAND_MENU = 'realmRunner.menu';
const COMMAND_SEND_FILE = 'realmRunner.sendFile';
const COMMAND_COPY_LATEST = 'realmRunner.copyLatest';
const COMMAND_OUTPUTS = 'realmRunner.outputs';
const COMMAND_RESET_OUTBOX = 'realmRunner.resetOutbox';
const COMMAND_SET_ACCESS_KEY = 'realmRunner.setAccessKey';
const COMMAND_CHOOSE_AGENT = 'realmRunner.chooseAgent';
const COMMAND_CHOOSE_MODEL = 'realmRunner.chooseModel';
const COMMAND_EDIT_INSTRUCTION = 'realmRunner.editInstruction';
const COMMAND_TOGGLE_ASK_INSTRUCTION = 'realmRunner.toggleAskInstruction';
const COMMAND_TOGGLE_MODE = 'realmRunner.toggleMode';
const COMMAND_SETUP_LOCAL = 'realmRunner.setupLocal';
const COMMAND_OPEN_SETTINGS = 'realmRunner.openSettings';
const COMMAND_STATUS_CLICK = 'realmRunner.statusClick';

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const isOfflineError = (e: unknown) => e instanceof ApiError && e.status === 0;

function elapsed(since: number): string {
	const s = Math.max(0, Math.floor((Date.now() - since) / 1000));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function formatTime(ms?: number | null): string {
	if (!ms) {
		return '';
	}
	const d = new Date(ms);
	const now = new Date();
	const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
	const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
	if (sameDay) {
		return time;
	}
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${time}`;
}

function jobOutput(job: Job) {
	return job.outputs.find(o => o.name.endsWith('.lean')) ?? job.outputs[0] ?? null;
}

function remoteJobIcon(job: Job): string {
	if (job.state === 'queued') {
		return '$(clock)';
	}
	if (job.state === 'running') {
		return '$(wrench)';
	}
	if (job.state === 'done' && jobOutput(job)) {
		return '$(check)';
	}
	return '$(close)';
}

function localJobIcon(job: ILocalJob): string {
	if (job.state === 'waiting_connection') {
		return '$(clock)';
	}
	if (job.state === 'running') {
		return '$(wrench)';
	}
	if (job.state === 'done') {
		return '$(check)';
	}
	return '$(close)';
}

interface IRealmRunnerService {
	readonly _serviceBrand: undefined;
	ensureStatusEntry(): void;
	menu(): Promise<void>;
	sendFile(): Promise<void>;
	copyLatest(): Promise<void>;
	showOutputs(knownGateway?: Gateway, knownJobs?: Job[]): Promise<void>;
	resetOutbox(): Promise<void>;
	setAccessKey(): Promise<boolean>;
	chooseAgent(): Promise<void>;
	chooseModel(known?: AgentInfo): Promise<void>;
	editInstruction(): Promise<void>;
	toggleAskInstruction(): Promise<void>;
	toggleMode(): Promise<void>;
	setupLocal(): Promise<void>;
	copyReadyResult(): Promise<void>;
}

const IRealmRunnerService = createDecorator<IRealmRunnerService>('realmRunnerService');

class RealmRunnerService extends Disposable implements IRealmRunnerService {

	declare readonly _serviceBrand: undefined;

	private readonly api: RealmRunnerApi;
	private readonly localService: IRealmRunnerLocalService;
	private statusEntry: IStatusbarEntryAccessor | undefined;

	// Remote mode state
	private remotePollGen = 0;
	private remoteTickTimer: ReturnType<typeof setInterval> | undefined;
	private remoteReadyResult: { text: string; name: string; took: string } | null = null;
	private remoteTooltip = 'idle';
	private readonly remoteLocalErrors: Job[] = [];

	// Local mode state
	private localPollGen = 0;
	private localTickTimer: ReturnType<typeof setInterval> | undefined;
	private localReadyResult: { text: string; name: string; took: string } | null = null;
	private localTooltip = 'idle';

	constructor(
		@IMainProcessService mainProcessService: IMainProcessService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ISecretStorageService private readonly secretStorageService: ISecretStorageService,
		@IStorageService private readonly storageService: IStorageService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IEditorService private readonly editorService: IEditorService,
		@ICommandService private readonly commandService: ICommandService,
		@IStatusbarService private readonly statusbarService: IStatusbarService,
	) {
		super();
		const requestClient = new RequestChannelClient(mainProcessService.getChannel('realmRunnerRequest'));
		this.api = new RealmRunnerApi(requestClient);
		this.localService = ProxyChannel.toService<IRealmRunnerLocalService>(mainProcessService.getChannel(REALM_RUNNER_LOCAL_CHANNEL));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('realmRunner.mode')) {
				this.refreshStatusBar();
			}
		}));
	}

	override dispose(): void {
		this.stopRemoteTracking();
		this.stopLocalTracking();
		super.dispose();
	}

	private mode(): RunnerMode {
		return this.configurationService.getValue<string>('realmRunner.mode') === 'local' ? 'local' : 'remote';
	}

	private localDir(): string {
		return (this.configurationService.getValue<string>('realmRunner.localDir') ?? '').trim();
	}

	private localRepo(): string {
		return (this.configurationService.getValue<string>('realmRunner.localRepo') ?? '').trim();
	}

	private localTemplate(): string {
		return (this.configurationService.getValue<string>('realmRunner.localTemplate') ?? '').trim();
	}

	ensureStatusEntry(): void {
		if (this.statusEntry) {
			return;
		}
		this.statusEntry = this._register(this.statusbarService.addEntry(
			{
				name: 'Realm Runner',
				text: BLANK_STATUS,
				ariaLabel: 'Realm Runner',
				tooltip: this.activeTooltip(),
				command: COMMAND_STATUS_CLICK,
			},
			'realmRunner.status',
			StatusbarAlignment.LEFT,
			{ location: { id: 'status.problems', priority: 50 }, alignment: StatusbarAlignment.RIGHT },
		));
	}

	private activeTooltip(): string {
		return this.mode() === 'local' ? this.localTooltip : this.remoteTooltip;
	}

	private refreshStatusBar(): void {
		this.ensureStatusEntry();
		this.statusEntry?.update({
			name: 'Realm Runner',
			text: BLANK_STATUS,
			ariaLabel: 'Realm Runner',
			tooltip: this.activeTooltip(),
			command: COMMAND_STATUS_CLICK,
		});
	}

	private setModeTooltip(target: RunnerMode, tooltip: string): void {
		if (target === 'local') {
			this.localTooltip = tooltip;
		} else {
			this.remoteTooltip = tooltip;
		}
		if (this.mode() === target) {
			this.refreshStatusBar();
		}
	}

	private stopRemoteTracking(): void {
		this.remotePollGen++;
		if (this.remoteTickTimer !== undefined) {
			clearInterval(this.remoteTickTimer);
			this.remoteTickTimer = undefined;
		}
	}

	private stopLocalTracking(): void {
		this.localPollGen++;
		if (this.localTickTimer !== undefined) {
			clearInterval(this.localTickTimer);
			this.localTickTimer = undefined;
		}
	}

	// --- remote storage helpers ---

	private linksKey(g: Gateway): string {
		return `realmRunner.links:${g.server}|${g.user}`;
	}

	private jobsKey(g: Gateway): string {
		return `realmRunner.jobs:${g.server}|${g.user}`;
	}

	private outputsKey(g: Gateway): string {
		return `realmRunner.outputs:${g.server}|${g.user}`;
	}

	private getJson<T>(key: string): T | undefined {
		const raw = this.storageService.get(key, StorageScope.APPLICATION);
		if (!raw) {
			return undefined;
		}
		try {
			return JSON.parse(raw) as T;
		} catch {
			return undefined;
		}
	}

	private setJson(key: string, value: unknown): void {
		this.storageService.store(key, JSON.stringify(value), StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	private getCachedJobs(g: Gateway): Job[] {
		return this.getJson<Job[]>(this.jobsKey(g)) ?? [];
	}

	private saveCachedJobs(g: Gateway, list: Job[]): void {
		this.setJson(this.jobsKey(g), list.slice(0, 20));
	}

	private getCachedOutput(g: Gateway, itemId: string): string | undefined {
		return this.getJson<Record<string, string>>(this.outputsKey(g))?.[itemId];
	}

	private saveCachedOutput(g: Gateway, itemId: string, text: string): void {
		const prev = this.getJson<Record<string, string>>(this.outputsKey(g)) ?? {};
		const next: Record<string, string> = { ...prev, [itemId]: text };
		const keys = Object.keys(next);
		if (keys.length > 20) {
			for (const k of keys.slice(0, keys.length - 20)) {
				delete next[k];
			}
		}
		this.setJson(this.outputsKey(g), next);
	}

	// --- shared settings helpers ---

	private defaultInstruction(): string {
		return (this.configurationService.getValue<string>('realmRunner.defaultInstruction') ?? '').trim();
	}

	private askForInstruction(): boolean {
		return this.configurationService.getValue<boolean>('realmRunner.askForInstruction') ?? false;
	}

	private prefs(): Prefs {
		const agent: Agent = this.configurationService.getValue<string>('realmRunner.agent') === 'opencode' ? 'opencode' : 'agy';
		const model = (this.configurationService.getValue<string>(`realmRunner.${agent}Model`) ?? '').trim();
		return { agent, model };
	}

	private async gateway(ask = true): Promise<Gateway> {
		const server = (this.configurationService.getValue<string>('realmRunner.server') ?? 'http://localhost:5678').trim() || 'http://localhost:5678';
		let user = (this.configurationService.getValue<string>('realmRunner.user') ?? '').trim();
		if (!user && ask) {
			const typed = await this.quickInputService.input({
				title: 'Realm Runner: your user name',
				prompt: 'Lowercase letters, digits, - and _. Your results go to your own outbox.',
				validateInput: async v => (USER_RE.test(v.trim()) ? null : '1-32 of a-z 0-9 _ -, starting with a letter or digit'),
				ignoreFocusLost: true,
			});
			if (!typed) {
				throw new Error('');
			}
			user = typed.trim();
			await this.configurationService.updateValue('realmRunner.user', user, ConfigurationTarget.USER);
		}
		if (!user) {
			throw new Error('set your user name first');
		}
		const key = (await this.secretStorageService.get(KEY_SECRET)) ?? '';
		return { server, key, user };
	}

	private async links(g: Gateway, fresh = false): Promise<Links> {
		const want = this.prefs();
		const cached = this.getJson<Links & { prefs?: string }>(this.linksKey(g));
		if (cached && !fresh && cached.prefs === JSON.stringify(want)) {
			return cached;
		}
		const got = await this.withKey(g, () => this.api.register(g, want));
		this.setJson(this.linksKey(g), { ...got, prefs: JSON.stringify(want) });
		return got;
	}

	private async withKey<T>(g: Gateway, fn: () => Promise<T>): Promise<T> {
		try {
			return await fn();
		} catch (e) {
			if (!(e instanceof ApiError) || e.status !== 401) {
				throw e;
			}
			if (!(await this.setAccessKey())) {
				throw new Error('');
			}
			g.key = (await this.secretStorageService.get(KEY_SECRET)) ?? '';
			return fn();
		}
	}

	private async withLinks<T>(g: Gateway, fn: (l: Links) => Promise<T>): Promise<T> {
		try {
			return await fn(await this.links(g));
		} catch (e) {
			if (!(e instanceof ApiError) || (e.status !== 404 && e.status !== 410)) {
				throw e;
			}
			return fn(await this.links(g, true));
		}
	}

	private activeFile(): { name: string; content: string } | null {
		const control = this.editorService.activeTextEditorControl;
		if (!isCodeEditor(control)) {
			return null;
		}
		const model = control.getModel();
		if (!model) {
			return null;
		}
		const uri = model.uri;
		const name = uri.scheme === Schemas.untitled ? 'untitled.lean' : basename(uri);
		return { name, content: model.getValue() };
	}

	// --- status bar click (mode-isolated) ---

	async copyReadyResult(): Promise<void> {
		if (this.mode() === 'local') {
			const current = this.localReadyResult;
			if (current) {
				await this.clipboardService.writeText(current.text);
				if (this.localReadyResult === current) {
					this.setModeTooltip('local', `copied (${current.took})`);
				}
				return;
			}
			const diskText = await this.localService.readOutput(this.localDir()).catch(() => null);
			if (diskText !== null && this.localTickTimer === undefined) {
				await this.clipboardService.writeText(diskText);
				this.setModeTooltip('local', 'copied output.lean');
			}
			return;
		}

		const current = this.remoteReadyResult;
		if (!current) {
			return;
		}
		await this.clipboardService.writeText(current.text);
		if (this.remoteReadyResult === current) {
			this.setModeTooltip('remote', `copied (${current.took})`);
		}
	}

	// --- remote polling & eager offline-ready caching ---

	private async downloadWhenOnline(g: Gateway, itemId: string, gen: number, onRetry: () => void): Promise<string | null> {
		while (gen === this.remotePollGen) {
			try {
				const text = await this.withLinks(g, l => this.api.download(l, itemId));
				if (gen !== this.remotePollGen) {
					return null;
				}
				this.saveCachedOutput(g, itemId, text);
				return text;
			} catch (e) {
				if (gen !== this.remotePollGen) {
					return null;
				}
				if (!isOfflineError(e)) {
					throw e;
				}
				onRetry();
				await sleep(5000);
			}
		}
		return null;
	}

	private recordRemoteLocalError(name: string, reason: string): void {
		const now = Date.now();
		this.remoteLocalErrors.unshift({
			id: `local-${now}`,
			names: [name],
			state: 'failed',
			created: now,
			finished: now,
			outputs: [],
			error: reason,
		});
		if (this.remoteLocalErrors.length > 20) {
			this.remoteLocalErrors.length = 20;
		}
	}

	private async sendAndTrackRemote(g: Gateway, name: string, content: string, instruction: string): Promise<void> {
		this.stopRemoteTracking();
		this.remoteReadyResult = null;
		const gen = this.remotePollGen;
		const started = Date.now();
		let label = 'sending';

		const render = () => {
			if (gen !== this.remotePollGen) {
				return;
			}
			this.setModeTooltip('remote', `${label} (${elapsed(started)})`);
		};

		render();
		this.remoteTickTimer = setInterval(render, 1000);

		let jobId: string | null = null;
		while (gen === this.remotePollGen && !jobId) {
			try {
				const item = await this.withLinks(g, l => this.api.sendFile(l, name, content, instruction));
				if (gen !== this.remotePollGen) {
					return;
				}
				jobId = item.id;
			} catch (e) {
				if (gen !== this.remotePollGen) {
					return;
				}
				if (isOfflineError(e)) {
					label = 'offline — retrying send';
					render();
					await sleep(5000);
					continue;
				}
				this.stopRemoteTracking();
				this.remoteReadyResult = null;
				const reason = e instanceof Error ? e.message.trim() : String(e).trim();
				if (reason) {
					this.setModeTooltip('remote', `error: ${reason}`);
					this.recordRemoteLocalError(name, reason);
				} else {
					this.setModeTooltip('remote', 'idle');
				}
				return;
			}
		}

		if (gen !== this.remotePollGen || !jobId) {
			return;
		}
		label = 'sent';
		render();

		while (gen === this.remotePollGen) {
			const s = await this.api.status(g, 5000).catch(() => null);
			if (gen !== this.remotePollGen) {
				return;
			}
			if (s) {
				this.saveCachedJobs(g, s.jobs);
			}
			const j = s?.jobs.find(x => x.id === jobId);
			if (j && (j.state === 'done' || j.state === 'failed')) {
				const out = jobOutput(j);
				if (j.state === 'done' && out) {
					label = 'downloading';
					render();
					try {
						const text = await this.downloadWhenOnline(g, out.id, gen, () => {
							label = 'offline — retrying download';
							render();
						});
						if (gen !== this.remotePollGen || text === null) {
							return;
						}
						this.stopRemoteTracking();
						const took = elapsed(started);
						this.remoteReadyResult = { text, name: out.name, took };
						this.setModeTooltip('remote', `completed — ready to copy (${took})`);
					} catch (e) {
						if (gen !== this.remotePollGen) {
							return;
						}
						this.stopRemoteTracking();
						this.remoteReadyResult = null;
						const reason = e instanceof Error ? e.message.trim() : String(e).trim();
						this.setModeTooltip('remote', reason ? `error: ${reason}` : 'error');
					}
				} else {
					this.stopRemoteTracking();
					this.remoteReadyResult = null;
					const reason = j.error?.trim();
					this.setModeTooltip('remote', reason ? `error: ${reason}` : 'error');
				}
				return;
			}
			label = !s ? 'retrying' : j ? (j.state === 'queued' ? 'queued' : 'working') : 'sent';
			render();
			await sleep(5000);
		}
	}

	// --- local runner polling & setup ---

	async setupLocal(): Promise<void> {
		this.stopLocalTracking();
		const gen = this.localPollGen;
		const started = Date.now();
		let stage = 'setting up';

		const render = () => {
			if (gen !== this.localPollGen) {
				return;
			}
			this.setModeTooltip('local', `${stage} (${elapsed(started)})`);
		};

		render();
		this.localTickTimer = setInterval(render, 1000);

		try {
			await this.localService.setup({
				localDir: this.localDir() || undefined,
				repoUrl: this.localRepo() || undefined,
				templateName: this.localTemplate() || undefined,
			});
		} catch (e) {
			if (gen !== this.localPollGen) {
				return;
			}
			this.stopLocalTracking();
			const reason = e instanceof Error ? e.message.trim() : String(e).trim();
			this.setModeTooltip('local', reason ? `error: ${reason}` : 'error');
			return;
		}

		while (gen === this.localPollGen) {
			await sleep(1500);
			if (gen !== this.localPollGen) {
				return;
			}
			const st = await this.localService.getStatus(this.localDir()).catch(() => null);
			if (gen !== this.localPollGen || !st) {
				continue;
			}
			if (st.settingUp) {
				stage = st.setupStage ? `setup: ${st.setupStage}` : 'setting up';
				render();
				continue;
			}
			this.stopLocalTracking();
			if (st.setupError) {
				this.setModeTooltip('local', `error: ${st.setupError}`);
			} else if (st.initialized) {
				this.setModeTooltip('local', `setup complete (${elapsed(started)})`);
			} else {
				this.setModeTooltip('local', 'idle');
			}
			return;
		}
	}

	private async sendAndTrackLocal(name: string, content: string, instruction: string): Promise<void> {
		this.stopLocalTracking();
		this.localReadyResult = null;
		const gen = this.localPollGen;
		const started = Date.now();
		let label = 'working';

		const render = () => {
			if (gen !== this.localPollGen) {
				return;
			}
			this.setModeTooltip('local', `${label} (${elapsed(started)})`);
		};

		render();
		this.localTickTimer = setInterval(render, 1000);

		const p = this.prefs();
		let job: ILocalJob;
		try {
			job = await this.localService.sendFile({
				localDir: this.localDir() || undefined,
				fileName: name,
				content,
				instruction,
				agent: p.agent,
				model: p.model,
			});
		} catch (e) {
			if (gen !== this.localPollGen) {
				return;
			}
			this.stopLocalTracking();
			this.localReadyResult = null;
			const reason = e instanceof Error ? e.message.trim() : String(e).trim();
			this.setModeTooltip('local', reason ? `error: ${reason}` : 'error');
			return;
		}

		while (gen === this.localPollGen) {
			await sleep(1500);
			if (gen !== this.localPollGen) {
				return;
			}
			const st = await this.localService.getStatus(this.localDir()).catch(() => null);
			if (gen !== this.localPollGen || !st) {
				continue;
			}
			const cur = st.jobs.find(j => j.id === job.id) ?? (st.activeJob?.id === job.id ? st.activeJob : undefined);
			if (!cur) {
				continue;
			}
			if (cur.state === 'done') {
				const text = await this.localService.readOutput(this.localDir(), cur.id).catch(() => null);
				if (gen !== this.localPollGen) {
					return;
				}
				this.stopLocalTracking();
				const took = elapsed(started);
				if (text !== null) {
					this.localReadyResult = { text, name: cur.name, took };
					this.setModeTooltip('local', `completed — ready to copy (${took})`);
				} else {
					this.localReadyResult = null;
					this.setModeTooltip('local', 'error: output.lean missing');
				}
				return;
			}
			if (cur.state === 'failed') {
				this.stopLocalTracking();
				this.localReadyResult = null;
				const reason = cur.error?.trim();
				this.setModeTooltip('local', reason ? `error: ${reason}` : 'error');
				return;
			}
			label = cur.state === 'waiting_connection' ? 'waiting for connection' : 'working';
			render();
		}
	}

	// --- commands ---

	async toggleMode(): Promise<void> {
		const next: RunnerMode = this.mode() === 'local' ? 'remote' : 'local';
		await this.configurationService.updateValue('realmRunner.mode', next, ConfigurationTarget.USER);
		this.refreshStatusBar();
	}

	async setAccessKey(): Promise<boolean> {
		const key = await this.quickInputService.input({
			title: 'Realm Runner: access key',
			prompt: 'The ACCESS_KEY from the server\'s .env (leave empty if the server has none)',
			password: true,
			ignoreFocusLost: true,
		});
		if (key === undefined) {
			return false;
		}
		await this.secretStorageService.set(KEY_SECRET, key.trim());
		return true;
	}

	async menu(): Promise<void> {
		const isLocal = this.mode() === 'local';
		const file = this.activeFile();
		const p = this.prefs();

		if (isLocal) {
			const st = await this.localService.getStatus(this.localDir()).catch(() => null);
			const stateLabel = !st
				? 'local'
				: st.settingUp
					? `local · ${st.setupStage ?? 'setting up'}`
					: !st.initialized
						? 'local · run Setup locally'
						: st.activeJob
							? `local · ${st.activeJob.state === 'waiting_connection' ? 'waiting for connection' : 'working'}`
							: `local · ready${st.jobs[0] ? ` · last job ${st.jobs[0].state}` : ''}`;
			const jobCount = st?.jobs.length ?? 0;
			const items: (IQuickPickItem & { run: () => Promise<unknown> })[] = [
				{
					label: '$(cloud-upload) Send current file',
					description: file ? file.name : 'no file open',
					run: () => this.sendFile(),
				},
				{ label: '$(clippy) Copy latest result', description: 'from local output.lean', run: () => this.copyLatest() },
				{
					label: '$(history) Outputs',
					description: jobCount ? `${jobCount} recent` : 'none yet',
					run: () => this.showOutputs(),
				},
				{
					label: '$(arrow-swap) Mode: Local',
					description: 'switch to Remote',
					run: () => this.toggleMode(),
				},
				{
					label: '$(cloud-download) Setup locally',
					description: st?.initialized ? 'installed (re-sync)' : 'fetch Lean project, Mathlib & references',
					run: () => this.setupLocal(),
				},
				{ label: `$(hubot) Agent: ${NAMES[p.agent]}`, description: 'switch', run: () => this.chooseAgent() },
				{ label: `$(symbol-enum) Model: ${p.model || 'default'}`, description: 'choose', run: () => this.chooseModel() },
				{
					label: '$(edit) Default instruction',
					description: this.defaultInstruction() ? 'yours' : 'default',
					run: () => this.editInstruction(),
				},
				{
					label: `$(comment) Ask for prompt details: ${this.askForInstruction() ? 'On' : 'Off'}`,
					description: 'toggle',
					run: () => this.toggleAskInstruction(),
				},
				{ label: '$(trash) Reset session', description: 'wipe session copy, output.lean & agent history', run: () => this.resetOutbox() },
				{
					label: '$(gear) Settings',
					run: () => this.commandService.executeCommand('workbench.action.openSettings', 'realmRunner'),
				},
			];
			const pick = await this.quickInputService.pick(items, { title: `Realm Runner · ${stateLabel}` });
			if (pick) {
				await pick.run();
			}
			return;
		}

		// Remote mode menu
		const g = await this.gateway(false).catch(() => null);
		let state = 'set your user name';
		let fetchedJobs: Job[] | undefined;
		if (g) {
			state = await this.api
				.status(g, 4000)
				.then(s => {
					fetchedJobs = s.jobs;
					this.saveCachedJobs(g, s.jobs);
					return `${g.user} · runner ${s.runner}${s.jobs[0] ? ` · last job ${s.jobs[0].state}` : ''}`;
				})
				.catch((e: Error) => {
					fetchedJobs = this.getCachedJobs(g);
					return `${g.user} · ${e instanceof ApiError && e.status === 401 ? 'needs access key' : 'offline'}`;
				});
		}
		const jobCount = (fetchedJobs?.length ?? 0) + this.remoteLocalErrors.length;
		const items: (IQuickPickItem & { run: () => Promise<unknown> })[] = [
			{
				label: '$(cloud-upload) Send current file',
				description: file ? file.name : 'no file open',
				run: () => this.sendFile(),
			},
			{ label: '$(clippy) Copy latest result', description: 'newest .lean in your outbox', run: () => this.copyLatest() },
			{
				label: '$(history) Outputs',
				description: jobCount ? `${jobCount} recent` : 'none yet',
				run: () => this.showOutputs(g ?? undefined, fetchedJobs),
			},
			{
				label: '$(arrow-swap) Mode: Remote',
				description: 'switch to Local',
				run: () => this.toggleMode(),
			},
			{
				label: '$(cloud-download) Setup locally',
				description: 'fetch Lean project, Mathlib & references',
				run: () => this.setupLocal(),
			},
			{ label: `$(hubot) Agent: ${NAMES[p.agent]}`, description: 'switch', run: () => this.chooseAgent() },
			{ label: `$(symbol-enum) Model: ${p.model || 'server default'}`, description: 'choose', run: () => this.chooseModel() },
			{
				label: '$(edit) Default instruction',
				description: this.defaultInstruction() ? 'yours' : 'server\'s',
				run: () => this.editInstruction(),
			},
			{
				label: `$(comment) Ask for prompt details: ${this.askForInstruction() ? 'On' : 'Off'}`,
				description: 'toggle',
				run: () => this.toggleAskInstruction(),
			},
			{ label: '$(trash) Reset outbox', description: 'fresh outbox and Lean project', run: () => this.resetOutbox() },
			{ label: '$(key) Set access key', run: () => this.setAccessKey() },
			{
				label: '$(gear) Settings',
				run: () => this.commandService.executeCommand('workbench.action.openSettings', 'realmRunner'),
			},
		];
		const pick = await this.quickInputService.pick(items, { title: `Realm Runner · ${state}` });
		if (pick) {
			await pick.run();
		}
	}

	async sendFile(): Promise<void> {
		const file = this.activeFile();
		if (!file) {
			return;
		}
		const isLocal = this.mode() === 'local';
		const g = isLocal ? null : await this.gateway();
		const mine = this.defaultInstruction();
		let instruction = mine;
		if (this.askForInstruction()) {
			const typed = await this.quickInputService.input({
				title: `Send ${file.name} to ${NAMES[this.prefs().agent]}${isLocal ? ' (Local)' : ''}`,
				prompt: `Instruction for this file (optional). Empty: ${mine ? 'your default instruction' : 'the default instruction'}.`,
				placeHolder: mine ? mine.split('\n')[0].slice(0, 100) : 'Fill in every sorry',
				ignoreFocusLost: true,
			});
			if (typed === undefined) {
				return;
			}
			instruction = typed.trim() || mine;
		}
		if (isLocal) {
			void this.sendAndTrackLocal(file.name, file.content, instruction);
		} else if (g) {
			void this.sendAndTrackRemote(g, file.name, file.content, instruction);
		}
	}

	async toggleAskInstruction(): Promise<void> {
		await this.configurationService.updateValue('realmRunner.askForInstruction', !this.askForInstruction(), ConfigurationTarget.USER);
	}

	async editInstruction(): Promise<void> {
		if (!this.defaultInstruction()) {
			if (this.mode() === 'local') {
				const st = await this.localService.getStatus(this.localDir());
				await this.configurationService.updateValue('realmRunner.defaultInstruction', st.defaultPrompt, ConfigurationTarget.USER);
			} else {
				const g = await this.gateway();
				const info = await this.withKey(g, () => this.api.serverInfo(g));
				await this.configurationService.updateValue('realmRunner.defaultInstruction', info.prompt, ConfigurationTarget.USER);
			}
		}
		await this.commandService.executeCommand('workbench.action.openSettings', 'realmRunner.defaultInstruction');
	}

	private async serverAgents(g: Gateway): Promise<AgentInfo[]> {
		return this.withKey(g, () => this.api.agents(g)).catch((e: Error) =>
			AGENTS.map(id => ({ id, name: NAMES[id], models: [], default: null, error: `couldn't list models: ${e.message}` })),
		);
	}

	async chooseAgent(): Promise<void> {
		const isLocal = this.mode() === 'local';
		const list: AgentInfo[] = isLocal
			? (await this.localService.listAgents(this.localDir())).map(a => ({ id: a.id, name: a.name, models: [...a.models], default: a.default, error: a.error }))
			: await this.serverAgents(await this.gateway());
		const current = this.prefs().agent;
		const pick = await this.quickInputService.pick(
			list.map(a => ({
				label: a.name,
				description: [a.id === current ? 'current' : '', a.error ?? (a.models.length ? `${a.models.length} models` : '')]
					.filter(Boolean)
					.join(' · '),
				agent: a,
			})),
			{ title: 'Realm Runner: which agent runs your jobs?' },
		);
		if (!pick) {
			return;
		}
		await this.configurationService.updateValue('realmRunner.agent', pick.agent.id, ConfigurationTarget.USER);
		await this.chooseModel(pick.agent);
	}

	async chooseModel(known?: AgentInfo): Promise<void> {
		const isLocal = this.mode() === 'local';
		const g = isLocal ? null : await this.gateway();
		const list: AgentInfo[] = known
			? [known]
			: isLocal
				? (await this.localService.listAgents(this.localDir())).map(a => ({ id: a.id, name: a.name, models: [...a.models], default: a.default, error: a.error }))
				: await this.serverAgents(g!);
		const agent = known ?? list.find(a => a.id === this.prefs().agent);
		if (!agent || !agent.models.length) {
			return;
		}
		const current = this.configurationService.getValue<string>(`realmRunner.${agent.id}Model`) ?? '';
		const pick = await this.quickInputService.pick(
			[
				{ label: isLocal ? 'Default' : 'Server default', description: [agent.default, current ? '' : 'current'].filter(Boolean).join(' · '), model: '' },
				...agent.models.map(m => ({
					label: m,
					description: [m === current ? 'current' : '', m.endsWith('-free') ? 'free' : ''].filter(Boolean).join(' · '),
					model: m,
				})),
			],
			{ title: `Realm Runner: ${agent.name} model`, matchOnDescription: true },
		);
		if (!pick) {
			return;
		}
		await this.configurationService.updateValue(`realmRunner.${agent.id}Model`, pick.model, ConfigurationTarget.USER);
		await this.configurationService.updateValue('realmRunner.agent', agent.id, ConfigurationTarget.USER);
		if (g) {
			await this.links(g, true);
		}
	}

	async showOutputs(knownGateway?: Gateway, knownJobs?: Job[]): Promise<void> {
		if (this.mode() === 'local') {
			const st = await this.localService.getStatus(this.localDir());
			const all = [...st.jobs].sort((a, b) => b.created - a.created);
			if (!all.length) {
				await this.quickInputService.pick([{ label: 'No local outputs yet' }], { title: 'Realm Runner (Local): Outputs' });
				return;
			}
			const items: (IQuickPickItem & { job: ILocalJob })[] = all.map(job => {
				const when = formatTime(job.finished ?? job.created);
				const stateTag = job.state === 'waiting_connection' ? 'waiting for connection' : job.state === 'running' ? 'working' : '';
				const description = [stateTag, when, job.id].filter(Boolean).join(' · ');
				const detail = job.state === 'failed' && job.error ? job.error.replace(/\s+/g, ' ').trim().slice(0, 140) : undefined;
				return { label: `${localJobIcon(job)} ${job.name}`, description, detail, job };
			});
			const pick = await this.quickInputService.pick(items, {
				title: 'Realm Runner (Local): Outputs (click to copy)',
				matchOnDescription: true,
				matchOnDetail: true,
			});
			if (!pick) {
				return;
			}
			const { job } = pick;
			if (job.state === 'running' || job.state === 'waiting_connection') {
				return;
			}
			if (job.state === 'done') {
				const text = await this.localService.readOutput(this.localDir(), job.id);
				if (text !== null) {
					await this.clipboardService.writeText(text);
					if (this.localTickTimer === undefined) {
						this.setModeTooltip('local', `copied ${job.name}`);
					}
				}
			} else {
				const msg = job.error?.trim() ? `error: ${job.error.trim()}` : 'error';
				await this.clipboardService.writeText(msg);
				if (this.localTickTimer === undefined) {
					this.setModeTooltip('local', 'copied error');
				}
			}
			return;
		}

		// Remote mode outputs
		const g = knownGateway ?? (await this.gateway());
		let remoteJobs: Job[];
		if (knownJobs) {
			remoteJobs = knownJobs;
		} else {
			try {
				remoteJobs = (await this.withKey(g, () => this.api.status(g, 5000))).jobs;
				this.saveCachedJobs(g, remoteJobs);
			} catch {
				remoteJobs = this.getCachedJobs(g);
			}
		}
		const all = [...remoteJobs, ...this.remoteLocalErrors].sort((a, b) => (b.created ?? 0) - (a.created ?? 0));
		if (!all.length) {
			await this.quickInputService.pick([{ label: 'No outputs yet' }], { title: 'Realm Runner: Outputs' });
			return;
		}
		const items: (IQuickPickItem & { job: Job })[] = all.map(job => {
			const out = jobOutput(job);
			const name = out?.name ?? job.names[0] ?? job.id;
			const when = formatTime(job.finished ?? job.created);
			const stateTag = job.state === 'queued' ? 'queued' : job.state === 'running' ? 'working' : '';
			const description = [stateTag, when, job.id].filter(Boolean).join(' · ');
			const failed = job.state === 'failed' || (job.state === 'done' && !out);
			const detail = failed && job.error ? job.error.replace(/\s+/g, ' ').trim().slice(0, 140) : undefined;
			return { label: `${remoteJobIcon(job)} ${name}`, description, detail, job };
		});
		const pick = await this.quickInputService.pick(items, {
			title: 'Realm Runner: Outputs (click to copy)',
			matchOnDescription: true,
			matchOnDetail: true,
		});
		if (!pick) {
			return;
		}
		const { job } = pick;
		if (job.state === 'queued' || job.state === 'running') {
			return;
		}
		const out = jobOutput(job);
		if (job.state === 'done' && out) {
			const cached = this.getCachedOutput(g, out.id);
			const text = cached ?? (await this.withLinks(g, l => this.api.download(l, out.id)));
			if (cached === undefined) {
				this.saveCachedOutput(g, out.id, text);
			}
			await this.clipboardService.writeText(text);
			if (this.remoteTickTimer === undefined) {
				this.setModeTooltip('remote', `copied ${out.name}`);
			}
		} else {
			const msg = job.error?.trim() ? `error: ${job.error.trim()}` : 'error';
			await this.clipboardService.writeText(msg);
			if (this.remoteTickTimer === undefined) {
				this.setModeTooltip('remote', 'copied error');
			}
		}
	}

	async copyLatest(): Promise<void> {
		if (this.mode() === 'local') {
			const text = await this.localService.readOutput(this.localDir());
			if (text !== null) {
				await this.clipboardService.writeText(text);
				if (this.localTickTimer === undefined) {
					this.setModeTooltip('local', 'copied output.lean');
				}
			}
			return;
		}

		const g = await this.gateway();
		try {
			const item = await this.withLinks(g, l => this.api.latestResult(l));
			if (!item) {
				return;
			}
			const text = await this.withLinks(g, l => this.api.download(l, item.id));
			this.saveCachedOutput(g, item.id, text);
			await this.clipboardService.writeText(text);
			return;
		} catch {
			if (this.remoteReadyResult) {
				await this.clipboardService.writeText(this.remoteReadyResult.text);
				return;
			}
			for (const job of this.getCachedJobs(g)) {
				const out = jobOutput(job);
				if (!out) {
					continue;
				}
				const cached = this.getCachedOutput(g, out.id);
				if (cached !== undefined) {
					await this.clipboardService.writeText(cached);
					return;
				}
			}
		}
	}

	async resetOutbox(): Promise<void> {
		if (this.mode() === 'local') {
			const pick = await this.quickInputService.pick(
				[
					{ label: 'Cancel' },
					{ label: 'Reset', description: 'Wipes the local session copy, output.lean, and its agy/opencode conversation history, then makes a fresh copy with cached Mathlib' },
				],
				{ title: 'Reset local session?' },
			);
			if (pick?.label !== 'Reset') {
				return;
			}
			this.stopLocalTracking();
			this.localReadyResult = null;
			await this.localService.resetSession(this.localDir());
			this.setModeTooltip('local', 'idle');
			return;
		}

		const g = await this.gateway();
		const pick = await this.quickInputService.pick(
			[
				{ label: 'Cancel' },
				{ label: 'Reset', description: 'Deletes all results, your Lean project on the server and the agents\' history' },
			],
			{ title: `Reset ${g.user}'s outbox?` },
		);
		if (pick?.label !== 'Reset') {
			return;
		}
		const fresh = await this.withKey(g, () => this.api.reset(g, this.prefs()));
		this.setJson(this.linksKey(g), { ...fresh, prefs: JSON.stringify(this.prefs()) });
		this.storageService.remove(this.jobsKey(g), StorageScope.APPLICATION);
		this.storageService.remove(this.outputsKey(g), StorageScope.APPLICATION);
		this.stopRemoteTracking();
		this.remoteReadyResult = null;
		this.remoteLocalErrors.length = 0;
		this.setModeTooltip('remote', 'idle');
	}
}

registerSingleton(IRealmRunnerService, RealmRunnerService, InstantiationType.Delayed);

// --- silent tooltip-free action view item for the invisible editor title button ---

class SilentMenuEntryActionViewItem extends MenuEntryActionViewItem {
	protected override getTooltip(): string {
		return '';
	}
}

class RealmRunnerContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.realmRunner';

	constructor(
		@IRealmRunnerService realmRunnerService: IRealmRunnerService,
		@IActionViewItemService actionViewItemService: IActionViewItemService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		realmRunnerService.ensureStatusEntry();
		const viewItemDisposable = this._register(actionViewItemService.register(MenuId.EditorTitle, COMMAND_MENU, (action, options) => {
			if (!(action instanceof MenuItemAction)) {
				return undefined;
			}
			return instantiationService.createInstance(SilentMenuEntryActionViewItem, action, options);
		}));
		markAsSingleton(viewItemDisposable);
	}
}

registerWorkbenchContribution2(RealmRunnerContribution.ID, RealmRunnerContribution, WorkbenchPhase.AfterRestored);

// --- configuration ---

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'realmRunner',
	title: localize('realmRunner.config.title', 'Realm Runner'),
	type: 'object',
	properties: {
		'realmRunner.mode': {
			type: 'string',
			enum: ['remote', 'local'],
			enumDescriptions: [
				localize('realmRunner.mode.remote', 'Send jobs to your remote n8n/realm server.'),
				localize('realmRunner.mode.local', 'Run agy or opencode locally in a cached Lean session copy.'),
			],
			default: 'remote',
			scope: ConfigurationScope.APPLICATION,
			description: localize('realmRunner.mode', 'Whether Realm Runner runs jobs on the remote server or locally via your installed agy/opencode CLI.'),
		},
		'realmRunner.localDir': {
			type: 'string',
			default: '',
			scope: ConfigurationScope.APPLICATION,
			description: localize('realmRunner.localDir', 'Local data folder holding template/, session/, and output.lean. Empty: OS app-data default.'),
		},
		'realmRunner.localRepo': {
			type: 'string',
			default: 'git@github.com:MaxNoragami/realm-runner.git',
			scope: ConfigurationScope.APPLICATION,
			description: localize('realmRunner.localRepo', 'Git URL or local path used by Setup locally to fetch the Lean template and References.'),
		},
		'realmRunner.localTemplate': {
			type: 'string',
			default: 'acm-midterm2',
			scope: ConfigurationScope.APPLICATION,
			description: localize('realmRunner.localTemplate', 'Template folder name under templates/ fetched by Setup locally.'),
		},
		'realmRunner.server': {
			type: 'string',
			default: 'http://localhost:5678',
			scope: ConfigurationScope.APPLICATION,
			description: localize('realmRunner.server', 'The n8n gateway, e.g. https://n8n.example.com. The access key is stored with Realm Runner: Set Access Key.'),
		},
		'realmRunner.user': {
			type: 'string',
			default: '',
			scope: ConfigurationScope.APPLICATION,
			description: localize('realmRunner.user', 'Your user name (a-z 0-9 _ -). Each user has their own outbox (Remote mode only).'),
		},
		'realmRunner.agent': {
			type: 'string',
			enum: ['agy', 'opencode'],
			enumDescriptions: [
				localize('realmRunner.agent.agy', 'agy (Antigravity CLI), with realmRunner.agyModel'),
				localize('realmRunner.agent.opencode', 'opencode, with realmRunner.opencodeModel'),
			],
			default: 'agy',
			scope: ConfigurationScope.APPLICATION,
			description: localize('realmRunner.agent', 'Which agent runs your jobs.'),
		},
		'realmRunner.agyModel': {
			type: 'string',
			default: '',
			scope: ConfigurationScope.APPLICATION,
			description: localize('realmRunner.agyModel', 'agy model, e.g. gemini-4-neon-high. Empty: default. Pick from the list with Realm Runner: Choose Model.'),
		},
		'realmRunner.opencodeModel': {
			type: 'string',
			default: '',
			scope: ConfigurationScope.APPLICATION,
			description: localize('realmRunner.opencodeModel', 'opencode model, e.g. opencode/deepseek-v4.1-flash-free. Empty: default. Pick from the list with Realm Runner: Choose Model.'),
		},
		'realmRunner.defaultInstruction': {
			type: 'string',
			default: '',
			editPresentation: EditPresentationTypes.Multiline,
			scope: ConfigurationScope.APPLICATION,
			markdownDescription: localize('realmRunner.defaultInstruction', 'The instruction your jobs get when you send a file without typing one. Empty: the default (`DEFAULT_PROMPT`).'),
		},
		'realmRunner.askForInstruction': {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			description: localize('realmRunner.askForInstruction', 'Ask for additional prompt details each time you send a file. Off by default (sends immediately using your default instruction or the default).'),
		},
	},
});

// --- actions ---

function runQuietly(fn: () => Promise<unknown>): Promise<void> {
	return fn().then(() => undefined, () => undefined);
}

registerAction2(class RealmRunnerMenuAction extends Action2 {
	constructor() {
		super({
			id: COMMAND_MENU,
			title: localize2('realmRunner.menu', 'Realm Runner'),
			icon: Codicon.blank,
			f1: true,
			menu: {
				id: MenuId.EditorTitle,
				group: 'navigation',
				order: -1,
				when: ContextKeyExpr.or(
					ResourceContextKey.Scheme.isEqualTo(Schemas.file),
					ResourceContextKey.Scheme.isEqualTo(Schemas.untitled),
				),
			},
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		const service = accessor.get(IRealmRunnerService);
		return runQuietly(() => service.menu());
	}
});

registerAction2(class RealmRunnerSendFileAction extends Action2 {
	constructor() {
		super({
			id: COMMAND_SEND_FILE,
			title: localize2('realmRunner.sendFile', 'Send Current File'),
			category: REALM_CATEGORY,
			f1: true,
			keybinding: {
				weight: KeybindingWeight.WorkbenchContrib,
				primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyR,
				when: EditorContextKeys.editorTextFocus,
			},
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		const service = accessor.get(IRealmRunnerService);
		return runQuietly(() => service.sendFile());
	}
});

registerAction2(class RealmRunnerCopyLatestAction extends Action2 {
	constructor() {
		super({
			id: COMMAND_COPY_LATEST,
			title: localize2('realmRunner.copyLatest', 'Copy Latest Result'),
			category: REALM_CATEGORY,
			f1: true,
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		const service = accessor.get(IRealmRunnerService);
		return runQuietly(() => service.copyLatest());
	}
});

registerAction2(class RealmRunnerOutputsAction extends Action2 {
	constructor() {
		super({
			id: COMMAND_OUTPUTS,
			title: localize2('realmRunner.outputs', 'Outputs'),
			category: REALM_CATEGORY,
			f1: true,
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		const service = accessor.get(IRealmRunnerService);
		return runQuietly(() => service.showOutputs());
	}
});

registerAction2(class RealmRunnerToggleModeAction extends Action2 {
	constructor() {
		super({
			id: COMMAND_TOGGLE_MODE,
			title: localize2('realmRunner.toggleMode', 'Toggle Remote / Local Mode'),
			category: REALM_CATEGORY,
			f1: true,
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		const service = accessor.get(IRealmRunnerService);
		return runQuietly(() => service.toggleMode());
	}
});

registerAction2(class RealmRunnerSetupLocalAction extends Action2 {
	constructor() {
		super({
			id: COMMAND_SETUP_LOCAL,
			title: localize2('realmRunner.setupLocal', 'Setup Locally'),
			category: REALM_CATEGORY,
			f1: true,
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		const service = accessor.get(IRealmRunnerService);
		return runQuietly(() => service.setupLocal());
	}
});

registerAction2(class RealmRunnerResetOutboxAction extends Action2 {
	constructor() {
		super({
			id: COMMAND_RESET_OUTBOX,
			title: localize2('realmRunner.resetOutbox', 'Reset Outbox / Local Session'),
			category: REALM_CATEGORY,
			f1: true,
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		const service = accessor.get(IRealmRunnerService);
		return runQuietly(() => service.resetOutbox());
	}
});

registerAction2(class RealmRunnerSetAccessKeyAction extends Action2 {
	constructor() {
		super({
			id: COMMAND_SET_ACCESS_KEY,
			title: localize2('realmRunner.setAccessKey', 'Set Access Key'),
			category: REALM_CATEGORY,
			f1: true,
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		const service = accessor.get(IRealmRunnerService);
		return runQuietly(() => service.setAccessKey());
	}
});

registerAction2(class RealmRunnerChooseAgentAction extends Action2 {
	constructor() {
		super({
			id: COMMAND_CHOOSE_AGENT,
			title: localize2('realmRunner.chooseAgent', 'Choose Agent'),
			category: REALM_CATEGORY,
			f1: true,
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		const service = accessor.get(IRealmRunnerService);
		return runQuietly(() => service.chooseAgent());
	}
});

registerAction2(class RealmRunnerChooseModelAction extends Action2 {
	constructor() {
		super({
			id: COMMAND_CHOOSE_MODEL,
			title: localize2('realmRunner.chooseModel', 'Choose Model'),
			category: REALM_CATEGORY,
			f1: true,
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		const service = accessor.get(IRealmRunnerService);
		return runQuietly(() => service.chooseModel());
	}
});

registerAction2(class RealmRunnerEditInstructionAction extends Action2 {
	constructor() {
		super({
			id: COMMAND_EDIT_INSTRUCTION,
			title: localize2('realmRunner.editInstruction', 'Edit Default Instruction'),
			category: REALM_CATEGORY,
			f1: true,
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		const service = accessor.get(IRealmRunnerService);
		return runQuietly(() => service.editInstruction());
	}
});

registerAction2(class RealmRunnerToggleAskInstructionAction extends Action2 {
	constructor() {
		super({
			id: COMMAND_TOGGLE_ASK_INSTRUCTION,
			title: localize2('realmRunner.toggleAskInstruction', 'Toggle Ask for Instruction'),
			category: REALM_CATEGORY,
			f1: true,
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		const service = accessor.get(IRealmRunnerService);
		return runQuietly(() => service.toggleAskInstruction());
	}
});

registerAction2(class RealmRunnerOpenSettingsAction extends Action2 {
	constructor() {
		super({
			id: COMMAND_OPEN_SETTINGS,
			title: localize2('realmRunner.openSettings', 'Settings'),
			category: REALM_CATEGORY,
			f1: true,
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		const commandService = accessor.get(ICommandService);
		return runQuietly(() => commandService.executeCommand('workbench.action.openSettings', 'realmRunner'));
	}
});

registerAction2(class RealmRunnerStatusClickAction extends Action2 {
	constructor() {
		super({
			id: COMMAND_STATUS_CLICK,
			title: localize2('realmRunner.statusClick', 'Copy Ready Result'),
			f1: false,
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		const service = accessor.get(IRealmRunnerService);
		return runQuietly(() => service.copyReadyResult());
	}
});
