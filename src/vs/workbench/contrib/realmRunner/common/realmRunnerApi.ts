/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IHeaders } from '../../../../base/parts/request/common/request.js';
import { asText, IRequestService, NO_FETCH_TELEMETRY } from '../../../../platform/request/common/request.js';

export type Agent = 'agy' | 'opencode';
export const AGENTS: readonly Agent[] = ['agy', 'opencode'];

export interface Links {
	user: string;
	inbox: string;
	outbox: string;
	agent?: Agent;
	model?: string | null;
}

export interface Prefs {
	agent: Agent;
	model: string;
}

export interface AgentInfo {
	id: Agent;
	name: string;
	models: string[];
	default: string | null;
	error?: string;
}

export interface Item {
	id: string;
	kind: string;
	text: string | null;
	name: string | null;
	created: number;
}

export interface Job {
	id: string;
	names: string[];
	agent?: Agent;
	model?: string | null;
	state: 'queued' | 'running' | 'done' | 'failed';
	created?: number;
	finished?: number | null;
	outputs: { id: string; name: string }[];
	error: string | null;
}

export interface Status {
	runner: 'preparing' | 'ready' | 'error';
	detail: string | null;
	jobs: Job[];
}

export interface ServerInfo {
	default: Agent;
	prompt: string;
	agents: AgentInfo[];
}

export interface Gateway {
	server: string;
	key: string;
	user: string;
}

export class ApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
	}
}

export const USER_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

const trimSlash = (s: string) => s.replace(/\/+$/, '');

function hostOf(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		return url;
	}
}

export class RealmRunnerApi {

	constructor(private readonly requestService: IRequestService) { }

	private async callJson<T>(url: string, options: { method?: string; headers?: IHeaders; data?: string; timeout?: number } = {}): Promise<T> {
		let ctx;
		try {
			ctx = await this.requestService.request({
				type: options.method ?? 'GET',
				url,
				headers: options.headers,
				data: options.data,
				timeout: options.timeout ?? 30_000,
				disableCache: true,
				callSite: NO_FETCH_TELEMETRY,
			}, CancellationToken.None);
		} catch (e) {
			throw new ApiError(`can't reach ${hostOf(url)}: ${e instanceof Error ? e.message : String(e)}`, 0);
		}
		const status = ctx.res.statusCode ?? 0;
		const raw = (await asText(ctx)) ?? '';
		let body: (T & { error?: string; message?: string }) | null = null;
		try {
			body = raw ? JSON.parse(raw) : null;
		} catch {
			body = null;
		}
		if (status < 200 || status >= 300) {
			throw new ApiError(body?.error ?? body?.message ?? `HTTP ${status}`, status);
		}
		return body as T;
	}

	private gwUrl(g: Gateway, path: string): string {
		return `${trimSlash(g.server)}/webhook/rr/${path}`;
	}

	private gwHeaders(g: Gateway, extra?: IHeaders): IHeaders {
		const headers: IHeaders = { ...extra };
		if (g.key) {
			headers['authorization'] = `Bearer ${g.key}`;
		}
		return headers;
	}

	private postGateway<T>(g: Gateway, path: string, prefs?: Prefs, timeout = 120_000): Promise<T> {
		const payload = { user: g.user, ...(prefs ? { agent: prefs.agent, model: prefs.model } : {}) };
		return this.callJson<T>(this.gwUrl(g, path), {
			method: 'POST',
			headers: this.gwHeaders(g, { 'content-type': 'application/json' }),
			data: JSON.stringify(payload),
			timeout,
		});
	}

	register(g: Gateway, prefs?: Prefs): Promise<Links> {
		return this.postGateway<Links>(g, 'register', prefs, 120_000);
	}

	reset(g: Gateway, prefs?: Prefs): Promise<Links> {
		return this.postGateway<Links>(g, 'reset', prefs, 120_000);
	}

	serverInfo(g: Gateway): Promise<ServerInfo> {
		return this.callJson<ServerInfo>(this.gwUrl(g, 'models'), {
			headers: this.gwHeaders(g),
			timeout: 120_000,
		});
	}

	async agents(g: Gateway): Promise<AgentInfo[]> {
		return (await this.serverInfo(g)).agents;
	}

	status(g: Gateway, timeout = 15_000): Promise<Status> {
		return this.callJson<Status>(this.gwUrl(g, `status?user=${encodeURIComponent(g.user)}`), {
			headers: this.gwHeaders(g),
			timeout,
		});
	}

	sendFile(links: Links, name: string, content: string, instruction?: string): Promise<Item> {
		const boundary = `----RealmRunner${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
		const parts: string[] = [];
		if (instruction?.trim()) {
			parts.push(
				`--${boundary}\r\n` +
				`Content-Disposition: form-data; name="text"\r\n\r\n` +
				`${instruction.trim()}\r\n`,
			);
		}
		const safeName = name.replace(/["\r\n]/g, '_');
		parts.push(
			`--${boundary}\r\n` +
			`Content-Disposition: form-data; name="file"; filename="${safeName}"\r\n` +
			`Content-Type: text/plain; charset=utf-8\r\n\r\n` +
			`${content}\r\n`,
		);
		parts.push(`--${boundary}--\r\n`);
		return this.callJson<Item>(`${trimSlash(links.inbox)}/items`, {
			method: 'POST',
			headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
			data: parts.join(''),
			timeout: 30_000,
		});
	}

	async latestResult(links: Links): Promise<Item | null> {
		const { items } = await this.callJson<{ items: Item[] }>(`${trimSlash(links.outbox)}/items?kind=file&limit=20`);
		return items.find(i => i.name?.endsWith('.lean')) ?? items[0] ?? null;
	}

	async download(links: Links, itemId: string, timeout = 30_000): Promise<string> {
		const url = `${trimSlash(links.outbox)}/items/${encodeURIComponent(itemId)}/raw`;
		let ctx;
		try {
			ctx = await this.requestService.request({
				type: 'GET',
				url,
				timeout,
				disableCache: true,
				callSite: NO_FETCH_TELEMETRY,
			}, CancellationToken.None);
		} catch (e) {
			throw new ApiError(`can't reach realm: ${e instanceof Error ? e.message : String(e)}`, 0);
		}
		const status = ctx.res.statusCode ?? 0;
		if (status < 200 || status >= 300) {
			throw new ApiError(`download failed: ${status}`, status);
		}
		return (await asText(ctx)) ?? '';
	}
}
