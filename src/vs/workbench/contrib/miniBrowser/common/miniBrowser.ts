/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { localize, localize2 } from '../../../../nls.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

export const MiniBrowserActionCategory = localize2('miniBrowserCategory', "Mini Browser");

export enum MiniBrowserCommandId {
	Toggle = 'workbench.action.miniBrowser.toggle',
	Show = 'workbench.action.miniBrowser.show',
	Hide = 'workbench.action.miniBrowser.hide',
	Close = 'workbench.action.miniBrowser.close',
	FocusUrl = 'workbench.action.miniBrowser.focusUrl',
	GoBack = 'workbench.action.miniBrowser.goBack',
	GoForward = 'workbench.action.miniBrowser.goForward',
	Reload = 'workbench.action.miniBrowser.reload',
	ZoomIn = 'workbench.action.miniBrowser.zoomIn',
	ZoomOut = 'workbench.action.miniBrowser.zoomOut',
	ResetZoom = 'workbench.action.miniBrowser.resetZoom',
	ResetBounds = 'workbench.action.miniBrowser.resetBounds',
}

export const MiniBrowserHomeUrlSettingId = 'workbench.miniBrowser.homeUrl';
export const MiniBrowserShowStatusBarSettingId = 'workbench.miniBrowser.showStatusBarItem';
export const MiniBrowserDarkModeSettingId = 'workbench.miniBrowser.darkMode';

export const DEFAULT_MINI_BROWSER_HOME_URL = 'https://www.google.com/';

export const CONTEXT_MINI_BROWSER_VISIBLE = new RawContextKey<boolean>(
	'miniBrowserVisible',
	false,
	localize('miniBrowser.visibleContext', "Whether the built-in mini browser is currently visible in the editor area")
);

export const CONTEXT_MINI_BROWSER_FOCUSED = new RawContextKey<boolean>(
	'miniBrowserFocused',
	false,
	localize('miniBrowser.focusedContext', "Whether the built-in mini browser or its URL bar has keyboard focus")
);

export const DEFAULT_MINI_BROWSER_WIDTH = 420;
export const DEFAULT_MINI_BROWSER_HEIGHT = 310;
export const MIN_MINI_BROWSER_WIDTH = 260;
export const MIN_MINI_BROWSER_HEIGHT = 180;
export const MINI_BROWSER_INSET = 8;

export interface IMiniBrowserBounds {
	readonly left: number;
	readonly top: number;
	readonly width: number;
	readonly height: number;
}

export interface IMiniBrowserContainerSize {
	readonly width: number;
	readonly height: number;
}

export type MiniBrowserResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/**
 * Computes the horizontal and vertical inset used to keep the mini browser cleanly
 * separated from the editor area edges when space permits.
 */
function resolveInsets(container: IMiniBrowserContainerSize): { readonly x: number; readonly y: number } {
	return {
		x: container.width >= (MINI_BROWSER_INSET * 2) + 40 ? MINI_BROWSER_INSET : 0,
		y: container.height >= (MINI_BROWSER_INSET * 2) + 40 ? MINI_BROWSER_INSET : 0,
	};
}

function clampNumber(value: number, min: number, max: number): number {
	if (max < min) {
		return min;
	}
	return Math.min(Math.max(value, min), max);
}

/**
 * Computes the default bottom-right bounds for the mini browser inside the editor area.
 */
export function computeDefaultMiniBrowserBounds(container: IMiniBrowserContainerSize): IMiniBrowserBounds {
	const inset = resolveInsets(container);
	const maxWidth = Math.max(0, container.width - (inset.x * 2));
	const maxHeight = Math.max(0, container.height - (inset.y * 2));
	const width = Math.min(DEFAULT_MINI_BROWSER_WIDTH, maxWidth);
	const height = Math.min(DEFAULT_MINI_BROWSER_HEIGHT, maxHeight);
	const margin = Math.max(inset.x, 12);
	return clampMiniBrowserBounds({
		left: container.width - width - margin,
		top: container.height - height - margin,
		width,
		height,
	}, container);
}

/**
 * Clamps mini browser bounds so the floating window stays strictly locked inside
 * the editor ("code") part container.
 */
export function clampMiniBrowserBounds(bounds: IMiniBrowserBounds, container: IMiniBrowserContainerSize): IMiniBrowserBounds {
	const safeContainerWidth = Math.max(0, Math.floor(container.width));
	const safeContainerHeight = Math.max(0, Math.floor(container.height));
	if (safeContainerWidth === 0 || safeContainerHeight === 0) {
		return { left: 0, top: 0, width: 0, height: 0 };
	}

	const inset = resolveInsets({ width: safeContainerWidth, height: safeContainerHeight });
	const maxWidth = Math.max(0, safeContainerWidth - (inset.x * 2));
	const maxHeight = Math.max(0, safeContainerHeight - (inset.y * 2));
	const minWidth = Math.min(MIN_MINI_BROWSER_WIDTH, maxWidth);
	const minHeight = Math.min(MIN_MINI_BROWSER_HEIGHT, maxHeight);

	const width = Math.round(clampNumber(bounds.width, minWidth, maxWidth));
	const height = Math.round(clampNumber(bounds.height, minHeight, maxHeight));
	const left = Math.round(clampNumber(bounds.left, inset.x, safeContainerWidth - inset.x - width));
	const top = Math.round(clampNumber(bounds.top, inset.y, safeContainerHeight - inset.y - height));

	return { left, top, width, height };
}

/**
 * Computes resized bounds from a starting rectangle and pointer deltas while keeping
 * opposite edges anchored and strictly locking the result inside the editor area.
 */
export function applyMiniBrowserResize(
	startBounds: IMiniBrowserBounds,
	direction: MiniBrowserResizeDirection,
	deltaX: number,
	deltaY: number,
	container: IMiniBrowserContainerSize
): IMiniBrowserBounds {
	const safeContainerWidth = Math.max(0, Math.floor(container.width));
	const safeContainerHeight = Math.max(0, Math.floor(container.height));
	if (safeContainerWidth === 0 || safeContainerHeight === 0) {
		return { left: 0, top: 0, width: 0, height: 0 };
	}

	const inset = resolveInsets({ width: safeContainerWidth, height: safeContainerHeight });
	const maxWidth = Math.max(0, safeContainerWidth - (inset.x * 2));
	const maxHeight = Math.max(0, safeContainerHeight - (inset.y * 2));
	const minWidth = Math.min(MIN_MINI_BROWSER_WIDTH, maxWidth);
	const minHeight = Math.min(MIN_MINI_BROWSER_HEIGHT, maxHeight);

	const clampedStart = clampMiniBrowserBounds(startBounds, container);
	let left = clampedStart.left;
	let top = clampedStart.top;
	let width = clampedStart.width;
	let height = clampedStart.height;

	const right = clampedStart.left + clampedStart.width;
	const bottom = clampedStart.top + clampedStart.height;

	if (direction.includes('e')) {
		const maxRightWidth = Math.max(minWidth, safeContainerWidth - inset.x - left);
		width = clampNumber(clampedStart.width + deltaX, minWidth, maxRightWidth);
	} else if (direction.includes('w')) {
		left = clampNumber(clampedStart.left + deltaX, inset.x, right - minWidth);
		width = right - left;
	}

	if (direction.includes('s')) {
		const maxBottomHeight = Math.max(minHeight, safeContainerHeight - inset.y - top);
		height = clampNumber(clampedStart.height + deltaY, minHeight, maxBottomHeight);
	} else if (direction.includes('n')) {
		top = clampNumber(clampedStart.top + deltaY, inset.y, bottom - minHeight);
		height = bottom - top;
	}

	return clampMiniBrowserBounds({ left, top, width, height }, container);
}

/**
 * Normalizes a user-entered URL or search query into a navigable `http:`/`https:` URL.
 */
export function normalizeMiniBrowserInput(rawInput: string, fallbackUrl: string = DEFAULT_MINI_BROWSER_HOME_URL): string {
	const trimmed = rawInput.trim();
	if (!trimmed) {
		return fallbackUrl;
	}

	if (/^https?:\/\//i.test(trimmed)) {
		const parsed = URL.parse(trimmed);
		return parsed ? parsed.href : fallbackUrl;
	}

	// Localhost, loopback, or IPv4 host[:port][/path] -> http://
	if (!/\s/.test(trimmed) && (/^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])(?::\d+)?(?:\/.*)?$/i.test(trimmed)
		|| /^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?:\/.*)?$/.test(trimmed))) {
		const parsed = URL.parse(`http://${trimmed}`);
		if (parsed) {
			return parsed.href;
		}
	}

	// Domain-like input with no whitespace (e.g. github.com, docs.python.org/3, intranet:8080) -> https://
	if (!/\s/.test(trimmed) && (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[:/?#].*)?$/i.test(trimmed)
		|| /^[a-z0-9-]+:\d+(?:[/?#].*)?$/i.test(trimmed))) {
		const parsed = URL.parse(`https://${trimmed}`);
		if (parsed) {
			return parsed.href;
		}
	}

	// Otherwise treat as a Google search query
	return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

export const IMiniBrowserService = createDecorator<IMiniBrowserService>('miniBrowserService');

/**
 * Controls the built-in floating mini browser locked inside the editor area.
 */
export interface IMiniBrowserService {
	readonly _serviceBrand: undefined;

	/** Whether the mini browser floating window is currently visible. */
	readonly isVisible: boolean;

	/** Whether a live background browser page has been created and is running. */
	readonly hasActivePage: boolean;

	/** Fires when visibility changes. */
	readonly onDidChangeVisibility: Event<boolean>;

	/** Fires when the background running state changes (created or closed). */
	readonly onDidChangeActiveState: Event<boolean>;

	/** Toggle visibility; hiding keeps the live page running in the background. */
	toggle(): Promise<void>;

	/** Show the mini browser, optionally navigating to `url`. */
	show(url?: string): Promise<void>;

	/** Hide the mini browser while keeping its page alive in the background. */
	hide(): void;

	/** Close and dispose the background browser page (cookies/logins still persist). */
	close(): void;

	/** Focus and select the mini browser URL bar (showing the widget if hidden). */
	focusUrlBar(): Promise<void>;

	goBack(): void;
	goForward(): void;
	reload(hard?: boolean): void;
	zoomIn(): void;
	zoomOut(): void;
	resetZoom(): void;
	resetBounds(): void;
}
