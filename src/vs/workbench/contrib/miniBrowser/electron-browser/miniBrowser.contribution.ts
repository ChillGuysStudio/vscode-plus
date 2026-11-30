/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { workbenchConfigurationNodeBase } from '../../../common/configuration.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IStatusbarEntry, IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
import {
	CONTEXT_MINI_BROWSER_FOCUSED,
	CONTEXT_MINI_BROWSER_VISIBLE,
	DEFAULT_MINI_BROWSER_HOME_URL,
	IMiniBrowserService,
	MiniBrowserActionCategory,
	MiniBrowserCommandId,
	MiniBrowserDarkModeSettingId,
	MiniBrowserHomeUrlSettingId,
	MiniBrowserShowStatusBarSettingId,
} from '../common/miniBrowser.js';
import { MiniBrowserService } from './miniBrowserWidget.js';

registerSingleton(IMiniBrowserService, MiniBrowserService, InstantiationType.Delayed);

// #region Configuration

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	...workbenchConfigurationNodeBase,
	properties: {
		[MiniBrowserHomeUrlSettingId]: {
			type: 'string',
			default: DEFAULT_MINI_BROWSER_HOME_URL,
			description: localize('miniBrowser.homeUrl.description', "Default URL opened when launching the built-in Mini Browser for the first time."),
			scope: ConfigurationScope.APPLICATION,
		},
		[MiniBrowserShowStatusBarSettingId]: {
			type: 'boolean',
			default: false,
			description: localize('miniBrowser.showStatusBarItem.description', "Controls whether a compact toggle icon for the built-in Mini Browser is shown in the status bar."),
			scope: ConfigurationScope.APPLICATION,
		},
		[MiniBrowserDarkModeSettingId]: {
			type: 'boolean',
			default: true,
			description: localize('miniBrowser.darkMode.description', "Controls whether the built-in Mini Browser renders webpages and chrome in dark mode."),
			scope: ConfigurationScope.APPLICATION,
		}
	}
});

// #endregion

// #region Actions & Keybindings

registerAction2(class ToggleMiniBrowserAction extends Action2 {
	constructor() {
		super({
			id: MiniBrowserCommandId.Toggle,
			title: localize2('miniBrowser.toggle', "Toggle Mini Browser"),
			category: MiniBrowserActionCategory,
			f1: true,
			toggled: CONTEXT_MINI_BROWSER_VISIBLE,
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyMod.Alt | KeyCode.KeyB,
				weight: KeybindingWeight.WorkbenchContrib,
			},
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const miniBrowserService = accessor.get(IMiniBrowserService);
		await miniBrowserService.toggle();
	}
});

registerAction2(class ShowMiniBrowserAction extends Action2 {
	constructor() {
		super({
			id: MiniBrowserCommandId.Show,
			title: localize2('miniBrowser.show', "Show Mini Browser"),
			category: MiniBrowserActionCategory,
			f1: true,
		});
	}

	override async run(accessor: ServicesAccessor, url?: string): Promise<void> {
		const miniBrowserService = accessor.get(IMiniBrowserService);
		await miniBrowserService.show(typeof url === 'string' ? url : undefined);
	}
});

registerAction2(class HideMiniBrowserAction extends Action2 {
	constructor() {
		super({
			id: MiniBrowserCommandId.Hide,
			title: localize2('miniBrowser.hideAction', "Hide Mini Browser"),
			category: MiniBrowserActionCategory,
			f1: true,
			precondition: CONTEXT_MINI_BROWSER_VISIBLE,
		});
	}

	override run(accessor: ServicesAccessor): void {
		accessor.get(IMiniBrowserService).hide();
	}
});

registerAction2(class CloseMiniBrowserAction extends Action2 {
	constructor() {
		super({
			id: MiniBrowserCommandId.Close,
			title: localize2('miniBrowser.closeAction', "Close Mini Browser (End Background Page)"),
			category: MiniBrowserActionCategory,
			f1: true,
		});
	}

	override run(accessor: ServicesAccessor): void {
		accessor.get(IMiniBrowserService).close();
	}
});

registerAction2(class FocusMiniBrowserUrlAction extends Action2 {
	constructor() {
		super({
			id: MiniBrowserCommandId.FocusUrl,
			title: localize2('miniBrowser.focusUrl', "Focus URL Bar"),
			category: MiniBrowserActionCategory,
			f1: true,
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyCode.KeyL,
				when: CONTEXT_MINI_BROWSER_FOCUSED,
				weight: KeybindingWeight.WorkbenchContrib + 50,
			}
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IMiniBrowserService).focusUrlBar();
	}
});

registerAction2(class MiniBrowserGoBackAction extends Action2 {
	constructor() {
		super({
			id: MiniBrowserCommandId.GoBack,
			title: localize2('miniBrowser.goBack', "Go Back"),
			category: MiniBrowserActionCategory,
			f1: true,
			precondition: CONTEXT_MINI_BROWSER_VISIBLE,
			keybinding: {
				primary: KeyMod.Alt | KeyCode.LeftArrow,
				mac: { primary: KeyMod.CtrlCmd | KeyCode.BracketLeft },
				when: CONTEXT_MINI_BROWSER_FOCUSED,
				weight: KeybindingWeight.WorkbenchContrib + 50,
			}
		});
	}

	override run(accessor: ServicesAccessor): void {
		accessor.get(IMiniBrowserService).goBack();
	}
});

registerAction2(class MiniBrowserGoForwardAction extends Action2 {
	constructor() {
		super({
			id: MiniBrowserCommandId.GoForward,
			title: localize2('miniBrowser.goForward', "Go Forward"),
			category: MiniBrowserActionCategory,
			f1: true,
			precondition: CONTEXT_MINI_BROWSER_VISIBLE,
			keybinding: {
				primary: KeyMod.Alt | KeyCode.RightArrow,
				mac: { primary: KeyMod.CtrlCmd | KeyCode.BracketRight },
				when: CONTEXT_MINI_BROWSER_FOCUSED,
				weight: KeybindingWeight.WorkbenchContrib + 50,
			}
		});
	}

	override run(accessor: ServicesAccessor): void {
		accessor.get(IMiniBrowserService).goForward();
	}
});

registerAction2(class MiniBrowserReloadAction extends Action2 {
	constructor() {
		super({
			id: MiniBrowserCommandId.Reload,
			title: localize2('miniBrowser.reloadAction', "Reload Page"),
			category: MiniBrowserActionCategory,
			f1: true,
			precondition: CONTEXT_MINI_BROWSER_VISIBLE,
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyCode.KeyR,
				when: CONTEXT_MINI_BROWSER_FOCUSED,
				weight: KeybindingWeight.WorkbenchContrib + 50,
			}
		});
	}

	override run(accessor: ServicesAccessor): void {
		accessor.get(IMiniBrowserService).reload();
	}
});

registerAction2(class MiniBrowserZoomInAction extends Action2 {
	constructor() {
		super({
			id: MiniBrowserCommandId.ZoomIn,
			title: localize2('miniBrowser.zoomInAction', "Zoom In"),
			category: MiniBrowserActionCategory,
			f1: true,
			precondition: CONTEXT_MINI_BROWSER_VISIBLE,
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyCode.Equal,
				when: CONTEXT_MINI_BROWSER_FOCUSED,
				weight: KeybindingWeight.WorkbenchContrib + 50,
			}
		});
	}

	override run(accessor: ServicesAccessor): void {
		accessor.get(IMiniBrowserService).zoomIn();
	}
});

registerAction2(class MiniBrowserZoomOutAction extends Action2 {
	constructor() {
		super({
			id: MiniBrowserCommandId.ZoomOut,
			title: localize2('miniBrowser.zoomOutAction', "Zoom Out"),
			category: MiniBrowserActionCategory,
			f1: true,
			precondition: CONTEXT_MINI_BROWSER_VISIBLE,
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyCode.Minus,
				when: CONTEXT_MINI_BROWSER_FOCUSED,
				weight: KeybindingWeight.WorkbenchContrib + 50,
			}
		});
	}

	override run(accessor: ServicesAccessor): void {
		accessor.get(IMiniBrowserService).zoomOut();
	}
});

registerAction2(class MiniBrowserResetZoomAction extends Action2 {
	constructor() {
		super({
			id: MiniBrowserCommandId.ResetZoom,
			title: localize2('miniBrowser.resetZoomAction', "Reset Zoom"),
			category: MiniBrowserActionCategory,
			f1: true,
			precondition: CONTEXT_MINI_BROWSER_VISIBLE,
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyCode.Digit0,
				when: CONTEXT_MINI_BROWSER_FOCUSED,
				weight: KeybindingWeight.WorkbenchContrib + 50,
			}
		});
	}

	override run(accessor: ServicesAccessor): void {
		accessor.get(IMiniBrowserService).resetZoom();
	}
});

registerAction2(class MiniBrowserResetBoundsAction extends Action2 {
	constructor() {
		super({
			id: MiniBrowserCommandId.ResetBounds,
			title: localize2('miniBrowser.resetBoundsAction', "Reset Position and Size"),
			category: MiniBrowserActionCategory,
			f1: true,
		});
	}

	override run(accessor: ServicesAccessor): void {
		accessor.get(IMiniBrowserService).resetBounds();
	}
});

// #endregion

// #region Status Bar Contribution

class MiniBrowserStatusBarContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.miniBrowserStatusBar';

	private readonly _statusEntry = this._register(new MutableDisposable<IStatusbarEntryAccessor>());

	constructor(
		@IStatusbarService private readonly statusbarService: IStatusbarService,
		@IMiniBrowserService private readonly miniBrowserService: IMiniBrowserService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
	) {
		super();

		this._register(this.miniBrowserService.onDidChangeVisibility(() => this._update()));
		this._register(this.miniBrowserService.onDidChangeActiveState(() => this._update()));
		this._register(this.keybindingService.onDidUpdateKeybindings(() => this._update()));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(MiniBrowserShowStatusBarSettingId)) {
				this._update();
			}
		}));

		this._update();
	}

	private _update(): void {
		const enabled = this.configurationService.getValue<boolean>(MiniBrowserShowStatusBarSettingId) === true;
		if (!enabled) {
			this._statusEntry.clear();
			return;
		}

		const visible = this.miniBrowserService.isVisible;
		const activeInBackground = !visible && this.miniBrowserService.hasActivePage;
		const keybinding = this.keybindingService.lookupKeybinding(MiniBrowserCommandId.Toggle)?.getLabel();
		const shortcutSuffix = keybinding ? ` (${keybinding})` : '';

		let tooltip: string;
		if (visible) {
			tooltip = localize('miniBrowser.statusBar.visible', "Hide Mini Browser{0} — Stays Open in Background", shortcutSuffix);
		} else if (activeInBackground) {
			tooltip = localize('miniBrowser.statusBar.background', "Show Mini Browser{0} — Running in Background", shortcutSuffix);
		} else {
			tooltip = localize('miniBrowser.statusBar.open', "Open Mini Browser{0}", shortcutSuffix);
		}

		const entry: IStatusbarEntry = {
			name: localize('miniBrowser.statusBar.name', "Mini Browser"),
			text: activeInBackground ? '$(globe) $(primitive-dot)' : '$(globe)',
			ariaLabel: tooltip,
			tooltip,
			command: MiniBrowserCommandId.Toggle,
			kind: visible ? 'prominent' : 'standard',
		};

		if (this._statusEntry.value) {
			this._statusEntry.value.update(entry);
		} else {
			this._statusEntry.value = this.statusbarService.addEntry(entry, 'status.miniBrowser', StatusbarAlignment.RIGHT, 100);
		}
	}
}

registerWorkbenchContribution2(MiniBrowserStatusBarContribution.ID, MiniBrowserStatusBarContribution, WorkbenchPhase.Eventually);

// #endregion
