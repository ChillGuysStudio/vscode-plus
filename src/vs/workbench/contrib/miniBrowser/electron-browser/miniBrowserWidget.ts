/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/miniBrowser.css';
import { getZoomFactor, onDidChangeZoomLevel } from '../../../../base/browser/browser.js';
import { $, addDisposableListener, EventType, isAncestorOfActiveElement, scheduleAtNextAnimationFrame } from '../../../../base/browser/dom.js';
import { getDefaultHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { matchesSomeScheme, Schemas } from '../../../../base/common/network.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { browserZoomLabel } from '../../../../platform/browserView/common/browserView.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKey, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { IBrowserViewModel, IBrowserViewWorkbenchService } from '../../browserView/common/browserView.js';
import { focusWebContentsViewContainer, WebContentsViewHost } from '../../browserView/electron-browser/webContentsViewHost.js';
import {
	applyMiniBrowserResize,
	clampMiniBrowserBounds,
	computeDefaultMiniBrowserBounds,
	CONTEXT_MINI_BROWSER_FOCUSED,
	CONTEXT_MINI_BROWSER_VISIBLE,
	DEFAULT_MINI_BROWSER_HOME_URL,
	IMiniBrowserBounds,
	IMiniBrowserService,
	MiniBrowserCommandId,
	MiniBrowserDarkModeSettingId,
	MiniBrowserHomeUrlSettingId,
	MiniBrowserResizeDirection,
	normalizeMiniBrowserInput,
} from '../common/miniBrowser.js';

const STORAGE_KEY_LAST_URL = 'miniBrowser.lastUrl';
const STORAGE_KEY_BOUNDS = 'miniBrowser.bounds';

const RESIZE_DIRECTIONS: readonly MiniBrowserResizeDirection[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

/**
 * Built-in workbench service & floating editor-locked mini browser controller.
 *
 * The widget mounts inside `Parts.EDITOR_PART`, clamps all drag/resize operations strictly
 * within the code editor region, and keeps its native Electron `WebContentsView` alive in
 * the background when hidden so state, scroll position, and logged-in sessions persist.
 */
export class MiniBrowserService extends Disposable implements IMiniBrowserService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeVisibility = this._register(new Emitter<boolean>());
	readonly onDidChangeVisibility: Event<boolean> = this._onDidChangeVisibility.event;

	private readonly _onDidChangeActiveState = this._register(new Emitter<boolean>());
	readonly onDidChangeActiveState: Event<boolean> = this._onDidChangeActiveState.event;

	private readonly _visibleContext: IContextKey<boolean>;
	private readonly _focusedContext: IContextKey<boolean>;

	private _visible = false;
	private _interacting = false;
	private _urlInputFocused = false;
	private _domFocused = false;
	private _preferredBounds: IMiniBrowserBounds | undefined;
	private _renderedBounds: IMiniBrowserBounds | undefined;

	private _editorContainer: HTMLElement | undefined;
	private _root: HTMLElement | undefined;
	private _viewport: HTMLElement | undefined;
	private _backButton: HTMLButtonElement | undefined;
	private _forwardButton: HTMLButtonElement | undefined;
	private _reloadButton: HTMLButtonElement | undefined;
	private _zoomOutButton: HTMLButtonElement | undefined;
	private _zoomInButton: HTMLButtonElement | undefined;
	private _hideButton: HTMLButtonElement | undefined;
	private _urlInput: HTMLInputElement | undefined;
	private _loadingBar: HTMLElement | undefined;
	private _errorOverlay: HTMLElement | undefined;
	private _errorDetail: HTMLElement | undefined;

	private _host: WebContentsViewHost | undefined;
	private _model: IBrowserViewModel | undefined;
	private _creatingModelPromise: Promise<void> | undefined;

	private readonly _widgetStore = this._register(new DisposableStore());
	private readonly _modelStore = this._register(new DisposableStore());
	private readonly _pendingLayout = this._register(new MutableDisposable());
	private readonly _interactionStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly _zoomOutHover = this._register(new MutableDisposable());
	private readonly _zoomInHover = this._register(new MutableDisposable());
	private readonly _hideHover = this._register(new MutableDisposable());

	get isVisible(): boolean {
		return this._visible;
	}

	get hasActivePage(): boolean {
		return this._model !== undefined;
	}

	constructor(
		@IBrowserViewWorkbenchService private readonly browserViewWorkbenchService: IBrowserViewWorkbenchService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IStorageService private readonly storageService: IStorageService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IHoverService private readonly hoverService: IHoverService,
		@IEditorService private readonly editorService: IEditorService,
		@ILogService private readonly logService: ILogService,
	) {
		super();

		this._visibleContext = CONTEXT_MINI_BROWSER_VISIBLE.bindTo(contextKeyService);
		this._focusedContext = CONTEXT_MINI_BROWSER_FOCUSED.bindTo(contextKeyService);
		this._preferredBounds = this._loadSavedBounds();

		this._register(this.keybindingService.onDidUpdateKeybindings(() => this._updateHideTooltip()));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(MiniBrowserDarkModeSettingId)) {
				this._updateDarkModeClass();
			}
		}));
	}

	async toggle(): Promise<void> {
		if (this._visible) {
			this.hide();
		} else {
			await this.show();
		}
	}

	async show(url?: string): Promise<void> {
		if (!this._ensureMounted()) {
			return;
		}

		const wasVisible = this._visible;
		this._visible = true;
		this._visibleContext.set(true);
		if (!wasVisible) {
			this._onDidChangeVisibility.fire(true);
		}

		this._root?.classList.add('visible');
		this._layout();

		if (url) {
			const normalized = normalizeMiniBrowserInput(url, this._getConfiguredHomeUrl());
			if (this._model) {
				void this._navigateTo(normalized);
			} else {
				await this._ensureModel(normalized);
			}
		} else {
			await this._ensureModel();
		}

		if (this._visible) {
			this._layout();
			this._host?.setVisible(true);
			if (!this._urlInputFocused) {
				this._host?.tryFocus();
			}
		}
	}

	hide(): void {
		if (!this._visible) {
			return;
		}

		const hadFocus = this._domFocused || !!this._model?.focused;
		this._visible = false;
		this._visibleContext.set(false);
		this._interactionStore.clear();
		this._interacting = false;
		this._root?.classList.remove('visible', 'interacting', 'dragging');
		this._host?.setVisible(false, true);
		this._updateFocusState();
		this._onDidChangeVisibility.fire(false);

		if (hadFocus) {
			this.editorService.activeEditorPane?.focus();
		}
	}

	close(): void {
		this.hide();
		this._disposeModel();
	}

	async focusUrlBar(): Promise<void> {
		if (!this._visible) {
			await this.show();
		}
		if (this._urlInput) {
			this._urlInput.focus();
			this._urlInput.select();
		}
	}

	goBack(): void {
		if (this._model?.canGoBack) {
			void this._model.goBack();
		}
	}

	goForward(): void {
		if (this._model?.canGoForward) {
			void this._model.goForward();
		}
	}

	reload(hard?: boolean): void {
		if (this._model) {
			void this._model.reload(hard);
		}
	}

	zoomIn(): void {
		if (this._model?.canZoomIn) {
			void this._model.zoomIn();
		}
	}

	zoomOut(): void {
		if (this._model?.canZoomOut) {
			void this._model.zoomOut();
		}
	}

	resetZoom(): void {
		if (this._model) {
			void this._model.resetZoom();
		}
	}

	resetBounds(): void {
		if (!this._editorContainer) {
			this._preferredBounds = undefined;
			this.storageService.remove(STORAGE_KEY_BOUNDS, StorageScope.APPLICATION);
			return;
		}
		const editorRect = this._editorContainer.getBoundingClientRect();
		this._preferredBounds = computeDefaultMiniBrowserBounds({ width: editorRect.width, height: editorRect.height });
		this._saveBounds(this._preferredBounds);
		if (this._visible) {
			this._layout();
		}
	}

	private _ensureMounted(): boolean {
		if (this._root && this._editorContainer?.isConnected) {
			return true;
		}

		const editorContainer = this.layoutService.getContainer(mainWindow, Parts.EDITOR_PART);
		if (!editorContainer) {
			this.logService.warn('[MiniBrowser] Editor part container is not available.');
			return false;
		}

		this._widgetStore.clear();
		this._editorContainer = editorContainer;

		const root = $('.mini-browser-floating-window');
		root.setAttribute('role', 'region');
		root.setAttribute('aria-label', localize('miniBrowser.regionLabel', "Mini Browser"));

		// Header / drag bar
		const header = $('.mini-browser-header');
		const grip = $('.mini-browser-grip');
		grip.appendChild($(`span${ThemeIcon.asCSSSelector(Codicon.gripper)}`));
		header.appendChild(grip);

		const backButton = this._createNavButton(Codicon.arrowLeft, localize('miniBrowser.back', "Back"), () => this.goBack());
		const forwardButton = this._createNavButton(Codicon.arrowRight, localize('miniBrowser.forward', "Forward"), () => this.goForward());
		const reloadButton = this._createNavButton(Codicon.refresh, localize('miniBrowser.reload', "Reload"), () => this.reload());

		header.append(backButton, forwardButton, reloadButton);

		// URL form & input
		const urlForm = $<HTMLFormElement>('form.mini-browser-url-form');
		const urlInput = $<HTMLInputElement>('input.mini-browser-url-input');
		urlInput.type = 'text';
		urlInput.spellcheck = false;
		urlInput.autocomplete = 'off';
		urlInput.placeholder = localize('miniBrowser.urlPlaceholder', "Enter URL or search…");
		urlInput.setAttribute('aria-label', localize('miniBrowser.urlInputLabel', "Mini Browser Address Bar"));
		urlForm.appendChild(urlInput);
		header.appendChild(urlForm);

		// Zoom & Hide buttons
		const zoomOutButton = this._createNavButton(Codicon.zoomOut, undefined, () => this.zoomOut(), 'mini-browser-zoom-button');
		const zoomInButton = this._createNavButton(Codicon.zoomIn, undefined, () => this.zoomIn(), 'mini-browser-zoom-button');
		const hideButton = this._createNavButton(Codicon.chromeMinimize, undefined, () => this.hide(), 'mini-browser-hide-button');
		header.append(zoomOutButton, zoomInButton, hideButton);

		const loadingBar = $('.mini-browser-loading-bar');
		header.appendChild(loadingBar);

		// Browser viewport
		const viewport = $('.mini-browser-viewport.browser-container');
		viewport.tabIndex = 0;
		viewport.setAttribute('role', 'group');
		viewport.setAttribute('aria-label', localize('miniBrowser.viewportLabel', "Mini Browser Page Content"));

		// Error overlay inside viewport
		const errorOverlay = $('.mini-browser-error-overlay');
		const errorTitle = $('.mini-browser-error-title');
		errorTitle.textContent = localize('miniBrowser.loadFailedTitle', "Unable to Load Page");
		const errorDetail = $('.mini-browser-error-detail');
		const retryButton = $<HTMLButtonElement>('button.mini-browser-error-retry');
		retryButton.type = 'button';
		retryButton.textContent = localize('miniBrowser.retry', "Reload");
		this._widgetStore.add(addDisposableListener(retryButton, EventType.CLICK, () => this.reload()));
		errorOverlay.append(errorTitle, errorDetail, retryButton);

		const host = this._widgetStore.add(
			this.instantiationService.createInstance(WebContentsViewHost, mainWindow, () => focusWebContentsViewContainer(viewport))
		);
		viewport.append(host.screenshotElement, host.pauseElement, errorOverlay);
		host.onContainerCreated(viewport);

		root.append(header, viewport);

		// 8-direction resize handles strictly clamped to editor container
		for (const direction of RESIZE_DIRECTIONS) {
			const handle = $(`.mini-browser-resize-handle.resize-${direction}`);
			this._widgetStore.add(addDisposableListener(handle, EventType.POINTER_DOWN, e => {
				if (e.button !== 0) {
					return;
				}
				e.preventDefault();
				e.stopPropagation();
				this._beginInteraction('resize', e, handle, direction);
			}));
			root.appendChild(handle);
		}

		// Header drag (ignore clicks on interactive controls)
		this._widgetStore.add(addDisposableListener(header, EventType.POINTER_DOWN, e => {
			if (e.button !== 0) {
				return;
			}
			const target = e.target as HTMLElement | null;
			if (target?.closest('button, input, form')) {
				return;
			}
			e.preventDefault();
			this._beginInteraction('drag', e, header);
		}));

		// URL form submission & keyboard handling
		this._widgetStore.add(addDisposableListener(urlForm, EventType.SUBMIT, e => {
			e.preventDefault();
			const targetUrl = normalizeMiniBrowserInput(urlInput.value, this._getConfiguredHomeUrl());
			urlInput.value = targetUrl;
			urlInput.blur();
			void this._navigateTo(targetUrl);
			this._host?.tryFocus();
		}));

		this._widgetStore.add(addDisposableListener(urlInput, EventType.FOCUS, () => {
			this._urlInputFocused = true;
			urlInput.select();
			this._updateFocusState();
		}));

		this._widgetStore.add(addDisposableListener(urlInput, EventType.BLUR, () => {
			this._urlInputFocused = false;
			if (this._model?.url) {
				urlInput.value = this._model.url;
			}
			this._updateFocusState();
		}));

		this._widgetStore.add(addDisposableListener(urlInput, EventType.KEY_DOWN, e => {
			if (e.key === 'Escape') {
				e.preventDefault();
				e.stopPropagation();
				urlInput.value = this._model?.url ?? this._getInitialUrl();
				urlInput.blur();
				this._host?.tryFocus();
			}
		}));

		// Focus tracking on DOM chrome
		this._widgetStore.add(addDisposableListener(root, EventType.FOCUS_IN, () => {
			this._domFocused = true;
			this._updateFocusState();
		}));
		this._widgetStore.add(addDisposableListener(root, EventType.FOCUS_OUT, () => {
			this._domFocused = isAncestorOfActiveElement(root);
			this._updateFocusState();
		}));

		// Keep bounds locked inside editor part on every layout, resize, or zoom change
		const resizeObserver = new mainWindow.ResizeObserver(() => this._scheduleLayout());
		resizeObserver.observe(editorContainer);
		this._widgetStore.add(toDisposable(() => resizeObserver.disconnect()));

		this._widgetStore.add(this.layoutService.onDidLayoutMainContainer(() => this._scheduleLayout()));
		this._widgetStore.add(this.layoutService.onDidChangePartVisibility(e => {
			if (e.partId === Parts.EDITOR_PART) {
				this._scheduleLayout();
			}
		}));
		this._widgetStore.add(onDidChangeZoomLevel(windowId => {
			if (windowId === mainWindow.vscodeWindowId) {
				this._scheduleLayout();
			}
		}));

		editorContainer.appendChild(root);
		this._widgetStore.add(toDisposable(() => root.remove()));

		this._root = root;
		this._viewport = viewport;
		this._backButton = backButton;
		this._forwardButton = forwardButton;
		this._reloadButton = reloadButton;
		this._zoomOutButton = zoomOutButton;
		this._zoomInButton = zoomInButton;
		this._hideButton = hideButton;
		this._urlInput = urlInput;
		this._loadingBar = loadingBar;
		this._errorOverlay = errorOverlay;
		this._errorDetail = errorDetail;
		this._host = host;

		this._updateDarkModeClass();
		this._updateHideTooltip();
		this._updateToolbarState();
		return true;
	}

	private _updateDarkModeClass(): void {
		const darkMode = this.configurationService.getValue<boolean>(MiniBrowserDarkModeSettingId) !== false;
		this._root?.classList.toggle('dark-mode', darkMode);
	}

	private _createNavButton(icon: ThemeIcon, tooltip: string | undefined, onClick: () => void, extraClass?: string): HTMLButtonElement {
		const button = $<HTMLButtonElement>('button.mini-browser-nav-button');
		button.type = 'button';
		if (extraClass) {
			button.classList.add(extraClass);
		}
		button.appendChild($(`span${ThemeIcon.asCSSSelector(icon)}`));
		if (tooltip) {
			button.setAttribute('aria-label', tooltip);
			this._widgetStore.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), button, tooltip));
		}
		this._widgetStore.add(addDisposableListener(button, EventType.CLICK, e => {
			e.preventDefault();
			e.stopPropagation();
			onClick();
		}));
		return button;
	}

	private _beginInteraction(
		mode: 'drag' | 'resize',
		startEvent: PointerEvent,
		captureElement: HTMLElement,
		direction?: MiniBrowserResizeDirection
	): void {
		if (!this._editorContainer || !this._root) {
			return;
		}

		const editorRect = this._editorContainer.getBoundingClientRect();
		const containerSize = { width: editorRect.width, height: editorRect.height };
		const startBounds = this._renderedBounds
			?? clampMiniBrowserBounds(this._preferredBounds ?? computeDefaultMiniBrowserBounds(containerSize), containerSize);
		const startX = startEvent.clientX;
		const startY = startEvent.clientY;
		const pointerId = startEvent.pointerId;

		this._interacting = true;
		this._root.classList.add('interacting');
		if (mode === 'drag') {
			this._root.classList.add('dragging');
		}
		// Freeze native WebContentsView onto its screenshot during drag/resize so movement
		// stays locked at 60/120fps and the native view cannot steal pointer events.
		this._host?.setVisible(false, true);

		try {
			captureElement.setPointerCapture(pointerId);
		} catch {
			// Ignore if pointer capture is unavailable in synthetic tests
		}

		const store = new DisposableStore();
		this._interactionStore.value = store;

		const finish = () => {
			this._interactionStore.clear();
			this._interacting = false;
			this._root?.classList.remove('interacting', 'dragging');
			try {
				if (captureElement.hasPointerCapture(pointerId)) {
					captureElement.releasePointerCapture(pointerId);
				}
			} catch {
				// Ignore release errors
			}
			if (this._preferredBounds) {
				this._saveBounds(this._preferredBounds);
			}
			if (this._visible) {
				this._layout();
			}
		};

		store.add(addDisposableListener(mainWindow, EventType.POINTER_MOVE, moveEvent => {
			if (moveEvent.pointerId !== pointerId || !this._editorContainer || !this._root) {
				return;
			}
			const currentRect = this._editorContainer.getBoundingClientRect();
			const currentContainer = { width: currentRect.width, height: currentRect.height };
			const deltaX = moveEvent.clientX - startX;
			const deltaY = moveEvent.clientY - startY;

			const nextBounds = mode === 'drag'
				? clampMiniBrowserBounds({
					left: startBounds.left + deltaX,
					top: startBounds.top + deltaY,
					width: startBounds.width,
					height: startBounds.height,
				}, currentContainer)
				: applyMiniBrowserResize(startBounds, direction!, deltaX, deltaY, currentContainer);

			this._preferredBounds = nextBounds;
			this._applyDomBounds(nextBounds);
		}));

		store.add(addDisposableListener(mainWindow, EventType.POINTER_UP, upEvent => {
			if (upEvent.pointerId === pointerId) {
				finish();
			}
		}));

		store.add(addDisposableListener(mainWindow, 'pointercancel', cancelEvent => {
			if (cancelEvent.pointerId === pointerId) {
				finish();
			}
		}));
	}

	private _applyDomBounds(bounds: IMiniBrowserBounds): void {
		if (!this._root) {
			return;
		}
		this._renderedBounds = bounds;
		this._root.style.left = `${bounds.left}px`;
		this._root.style.top = `${bounds.top}px`;
		this._root.style.width = `${bounds.width}px`;
		this._root.style.height = `${bounds.height}px`;
		this._root.classList.toggle('compact', bounds.width < 340);
	}

	private _scheduleLayout(): void {
		if (!this._visible) {
			return;
		}
		this._pendingLayout.value = scheduleAtNextAnimationFrame(mainWindow, () => this._layout());
	}

	private _layout(): void {
		if (!this._root || !this._viewport || !this._editorContainer) {
			return;
		}

		if (!this._visible) {
			this._root.classList.remove('visible');
			this._host?.setVisible(false, true);
			return;
		}

		const editorVisible = this.layoutService.isVisible(Parts.EDITOR_PART, mainWindow);
		const editorRect = this._editorContainer.getBoundingClientRect();
		if (!editorVisible || editorRect.width < 40 || editorRect.height < 40) {
			this._root.classList.remove('visible');
			this._host?.setVisible(false, true);
			return;
		}

		this._root.classList.add('visible');
		const containerSize = { width: editorRect.width, height: editorRect.height };
		const targetBounds = this._preferredBounds ?? computeDefaultMiniBrowserBounds(containerSize);
		const clamped = clampMiniBrowserBounds(targetBounds, containerSize);
		this._applyDomBounds(clamped);

		if (this._interacting || !this._model) {
			return;
		}

		const viewportRect = this._viewport.getBoundingClientRect();
		if (viewportRect.width <= 0 || viewportRect.height <= 0) {
			this._scheduleLayout();
			return;
		}

		const zoomFactor = getZoomFactor(mainWindow);
		const snap = (value: number) => Math.floor(value * zoomFactor) / zoomFactor;
		const cornerRadius = parseFloat(mainWindow.getComputedStyle(this._viewport).borderBottomLeftRadius || '0') || 0;

		void this._model.layout({
			windowId: mainWindow.vscodeWindowId,
			x: snap(viewportRect.left),
			y: snap(viewportRect.top),
			width: Math.max(1, snap(viewportRect.width)),
			height: Math.max(1, snap(viewportRect.height)),
			zoomFactor,
			cornerRadius,
		});

		this._host?.layout();
		this._host?.setVisible(true);
	}

	private async _ensureModel(overrideUrl?: string): Promise<void> {
		if (this._model) {
			return;
		}
		if (this._creatingModelPromise) {
			await this._creatingModelPromise;
			return;
		}

		const initialUrl = overrideUrl ?? this._getInitialUrl();
		if (this._urlInput && !this._urlInputFocused) {
			this._urlInput.value = initialUrl;
		}

		this._creatingModelPromise = (async () => {
			try {
				await this.browserViewWorkbenchService.createMiniBrowserView(initialUrl, model => {
					this._attachModel(model);
				});
			} catch (error) {
				this.logService.error('[MiniBrowser] Failed to create mini browser view', error);
			} finally {
				this._creatingModelPromise = undefined;
			}
		})();

		await this._creatingModelPromise;
	}

	private _attachModel(model: IBrowserViewModel): void {
		this._modelStore.clear();
		this._model = model;
		this._host?.setModel(model);
		this._onDidChangeActiveState.fire(true);

		this._modelStore.add(model.onDidNavigate(event => {
			if (this._urlInput && !this._urlInputFocused) {
				this._urlInput.value = event.url;
			}
			this._persistUrlIfTrackable(event.url);
			this._updateToolbarState();
			this._scheduleLayout();
		}));

		this._modelStore.add(model.onDidChangeLoadingState(() => {
			this._updateToolbarState();
		}));

		this._modelStore.add(model.onDidChangeZoom(() => {
			this._updateToolbarState();
		}));

		this._modelStore.add(model.onDidChangeFocus(({ focused }) => {
			if (focused && this._viewport) {
				focusWebContentsViewContainer(this._viewport);
			}
			this._updateFocusState();
		}));

		this._modelStore.add(model.onWillDispose(() => {
			if (this._model === model) {
				this._model = undefined;
				this._modelStore.clear();
				this._host?.setModel(undefined);
				this._updateFocusState();
				this._updateToolbarState();
				this._onDidChangeActiveState.fire(false);
			}
		}));

		this._updateToolbarState();
		this._layout();
	}

	private _disposeModel(): void {
		const model = this._model;
		this._model = undefined;
		this._modelStore.clear();
		this._host?.setModel(undefined);
		if (model) {
			model.dispose();
			this._onDidChangeActiveState.fire(false);
		}
		this._updateFocusState();
		this._updateToolbarState();
	}

	private async _navigateTo(url: string): Promise<void> {
		if (!this._model) {
			await this._ensureModel(url);
			return;
		}
		this._persistUrlIfTrackable(url);
		try {
			await this._model.loadURL(url);
		} catch (error) {
			this.logService.warn(`[MiniBrowser] Navigation failed for ${url}`, error);
		}
	}

	private _updateToolbarState(): void {
		const model = this._model;
		if (this._backButton) {
			this._backButton.disabled = !model?.canGoBack;
		}
		if (this._forwardButton) {
			this._forwardButton.disabled = !model?.canGoForward;
		}
		if (this._reloadButton) {
			this._reloadButton.disabled = !model;
		}
		if (this._zoomOutButton) {
			this._zoomOutButton.disabled = !model?.canZoomOut;
			const zoomText = model ? browserZoomLabel(model.zoomFactor) : '100%';
			const label = localize('miniBrowser.zoomOutTooltip', "Zoom Out ({0})", zoomText);
			this._zoomOutButton.setAttribute('aria-label', label);
			this._zoomOutHover.value = this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), this._zoomOutButton, label);
		}
		if (this._zoomInButton) {
			this._zoomInButton.disabled = !model?.canZoomIn;
			const zoomText = model ? browserZoomLabel(model.zoomFactor) : '100%';
			const label = localize('miniBrowser.zoomInTooltip', "Zoom In ({0})", zoomText);
			this._zoomInButton.setAttribute('aria-label', label);
			this._zoomInHover.value = this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), this._zoomInButton, label);
		}
		if (this._loadingBar) {
			this._loadingBar.classList.toggle('loading', !!model?.loading);
		}
		if (this._errorOverlay && this._errorDetail) {
			const error = model?.error;
			this._errorOverlay.classList.toggle('visible', !!error);
			if (error) {
				this._errorDetail.textContent = `${error.url} (${error.errorDescription})`;
			}
		}
		if (this._urlInput && !this._urlInputFocused && model?.url) {
			this._urlInput.value = model.url;
		}
	}

	private _updateHideTooltip(): void {
		if (!this._hideButton) {
			return;
		}
		const keybinding = this.keybindingService.lookupKeybinding(MiniBrowserCommandId.Toggle)?.getLabel();
		const tooltip = keybinding
			? localize('miniBrowser.hideWithShortcut', "Hide Mini Browser ({0}) — Stays Open in Background", keybinding)
			: localize('miniBrowser.hide', "Hide Mini Browser — Stays Open in Background");
		this._hideButton.setAttribute('aria-label', tooltip);
		this._hideHover.value = this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), this._hideButton, tooltip);
	}

	private _updateFocusState(): void {
		const focused = this._visible && (this._domFocused || !!this._model?.focused);
		this._focusedContext.set(focused);
		this._root?.classList.toggle('focused', focused);
	}

	private _getConfiguredHomeUrl(): string {
		const configured = this.configurationService.getValue<string>(MiniBrowserHomeUrlSettingId);
		if (typeof configured === 'string' && configured.trim().length > 0) {
			return normalizeMiniBrowserInput(configured, DEFAULT_MINI_BROWSER_HOME_URL);
		}
		return DEFAULT_MINI_BROWSER_HOME_URL;
	}

	private _getInitialUrl(): string {
		const savedUrl = this.storageService.get(STORAGE_KEY_LAST_URL, StorageScope.APPLICATION);
		if (savedUrl && matchesSomeScheme(savedUrl, Schemas.http, Schemas.https)) {
			return savedUrl;
		}
		return this._getConfiguredHomeUrl();
	}

	private _persistUrlIfTrackable(url: string): void {
		if (url && matchesSomeScheme(url, Schemas.http, Schemas.https)) {
			this.storageService.store(STORAGE_KEY_LAST_URL, url, StorageScope.APPLICATION, StorageTarget.USER);
		}
	}

	private _loadSavedBounds(): IMiniBrowserBounds | undefined {
		const raw = this.storageService.get(STORAGE_KEY_BOUNDS, StorageScope.APPLICATION);
		if (!raw) {
			return undefined;
		}
		try {
			const parsed = JSON.parse(raw) as Partial<IMiniBrowserBounds>;
			if (typeof parsed.left === 'number' && Number.isFinite(parsed.left)
				&& typeof parsed.top === 'number' && Number.isFinite(parsed.top)
				&& typeof parsed.width === 'number' && Number.isFinite(parsed.width)
				&& typeof parsed.height === 'number' && Number.isFinite(parsed.height)) {
				return {
					left: parsed.left,
					top: parsed.top,
					width: parsed.width,
					height: parsed.height,
				};
			}
		} catch {
			// Ignore malformed persisted bounds
		}
		return undefined;
	}

	private _saveBounds(bounds: IMiniBrowserBounds): void {
		this.storageService.store(STORAGE_KEY_BOUNDS, JSON.stringify(bounds), StorageScope.APPLICATION, StorageTarget.USER);
	}

	override dispose(): void {
		this._disposeModel();
		super.dispose();
	}
}
