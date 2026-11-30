/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export const REALM_RUNNER_LOCAL_CHANNEL = 'realmRunnerLocal';

export type LocalAgent = 'agy' | 'opencode';

export interface ILocalAgentInfo {
	readonly id: LocalAgent;
	readonly name: string;
	readonly models: readonly string[];
	readonly default: string | null;
	readonly error?: string;
}

export interface ILocalJob {
	readonly id: string;
	readonly name: string;
	readonly state: 'running' | 'waiting_connection' | 'done' | 'failed';
	readonly created: number;
	readonly finished: number | null;
	readonly outputPath: string | null;
	readonly error: string | null;
}

export interface ILocalStatus {
	readonly initialized: boolean;
	readonly settingUp: boolean;
	readonly setupStage: string | null;
	readonly setupStarted: number | null;
	readonly setupError: string | null;
	readonly activeJob: ILocalJob | null;
	readonly jobs: readonly ILocalJob[];
	readonly defaultPrompt: string;
}

export interface ILocalSetupOptions {
	readonly localDir?: string;
	readonly repoUrl?: string;
	readonly templateName?: string;
}

export interface ILocalRunOptions {
	readonly localDir?: string;
	readonly fileName: string;
	readonly content: string;
	readonly instruction: string;
	readonly agent: LocalAgent;
	readonly model: string;
}

export interface IRealmRunnerLocalService {
	getStatus(localDir?: string): Promise<ILocalStatus>;
	setup(options: ILocalSetupOptions): Promise<void>;
	sendFile(options: ILocalRunOptions): Promise<ILocalJob>;
	resetSession(localDir?: string): Promise<void>;
	readOutput(localDir?: string, jobId?: string): Promise<string | null>;
	listAgents(localDir?: string): Promise<ILocalAgentInfo[]>;
}
