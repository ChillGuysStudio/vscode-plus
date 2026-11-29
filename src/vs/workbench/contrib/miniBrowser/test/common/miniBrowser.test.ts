/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { toCleanBrowserUserAgent } from '../../../../../platform/browserView/common/browserView.js';
import {
	applyMiniBrowserResize,
	clampMiniBrowserBounds,
	computeDefaultMiniBrowserBounds,
	DEFAULT_MINI_BROWSER_HEIGHT,
	DEFAULT_MINI_BROWSER_HOME_URL,
	DEFAULT_MINI_BROWSER_WIDTH,
	MINI_BROWSER_INSET,
	MIN_MINI_BROWSER_HEIGHT,
	MIN_MINI_BROWSER_WIDTH,
	normalizeMiniBrowserInput,
} from '../../common/miniBrowser.js';

suite('MiniBrowser', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	suite('clampMiniBrowserBounds', () => {
		const editor = { width: 1000, height: 700 };

		test('places default bounds in bottom-right inside editor bounds', () => {
			const bounds = computeDefaultMiniBrowserBounds(editor);
			assert.strictEqual(bounds.width, DEFAULT_MINI_BROWSER_WIDTH);
			assert.strictEqual(bounds.height, DEFAULT_MINI_BROWSER_HEIGHT);
			assert.ok(bounds.left >= MINI_BROWSER_INSET);
			assert.ok(bounds.top >= MINI_BROWSER_INSET);
			assert.ok(bounds.left + bounds.width <= editor.width - MINI_BROWSER_INSET);
			assert.ok(bounds.top + bounds.height <= editor.height - MINI_BROWSER_INSET);
		});

		test('locks dragged bounds strictly inside editor container on all edges', () => {
			const tooFarTopLeft = clampMiniBrowserBounds({ left: -200, top: -150, width: 400, height: 300 }, editor);
			assert.strictEqual(tooFarTopLeft.left, MINI_BROWSER_INSET);
			assert.strictEqual(tooFarTopLeft.top, MINI_BROWSER_INSET);

			const tooFarBottomRight = clampMiniBrowserBounds({ left: 950, top: 680, width: 400, height: 300 }, editor);
			assert.strictEqual(tooFarBottomRight.left + tooFarBottomRight.width, editor.width - MINI_BROWSER_INSET);
			assert.strictEqual(tooFarBottomRight.top + tooFarBottomRight.height, editor.height - MINI_BROWSER_INSET);
		});

		test('shrinks gracefully when editor container is smaller than minimum dimensions', () => {
			const tinyEditor = { width: 180, height: 120 };
			const bounds = clampMiniBrowserBounds({ left: 50, top: 50, width: 420, height: 310 }, tinyEditor);
			assert.ok(bounds.width <= tinyEditor.width - (MINI_BROWSER_INSET * 2));
			assert.ok(bounds.height <= tinyEditor.height - (MINI_BROWSER_INSET * 2));
			assert.ok(bounds.left >= 0 && bounds.left + bounds.width <= tinyEditor.width);
			assert.ok(bounds.top >= 0 && bounds.top + bounds.height <= tinyEditor.height);
		});

		test('returns zero bounds when editor container is collapsed', () => {
			assert.deepStrictEqual(
				clampMiniBrowserBounds({ left: 10, top: 10, width: 400, height: 300 }, { width: 0, height: 0 }),
				{ left: 0, top: 0, width: 0, height: 0 }
			);
		});
	});

	suite('applyMiniBrowserResize', () => {
		const editor = { width: 1000, height: 700 };
		const start = { left: 300, top: 200, width: 400, height: 300 };

		test('anchors opposite edges when resizing west and north', () => {
			const resized = applyMiniBrowserResize(start, 'nw', -100, -50, editor);
			assert.strictEqual(resized.left, 200);
			assert.strictEqual(resized.top, 150);
			assert.strictEqual(resized.left + resized.width, start.left + start.width);
			assert.strictEqual(resized.top + resized.height, start.top + start.height);
		});

		test('cannot resize outside editor boundaries in any direction', () => {
			const farNW = applyMiniBrowserResize(start, 'nw', -900, -900, editor);
			assert.strictEqual(farNW.left, MINI_BROWSER_INSET);
			assert.strictEqual(farNW.top, MINI_BROWSER_INSET);
			assert.strictEqual(farNW.left + farNW.width, start.left + start.width);
			assert.strictEqual(farNW.top + farNW.height, start.top + start.height);

			const farSE = applyMiniBrowserResize(start, 'se', 900, 900, editor);
			assert.strictEqual(farSE.left, start.left);
			assert.strictEqual(farSE.top, start.top);
			assert.strictEqual(farSE.left + farSE.width, editor.width - MINI_BROWSER_INSET);
			assert.strictEqual(farSE.top + farSE.height, editor.height - MINI_BROWSER_INSET);
		});

		test('enforces minimum size while keeping opposite edge anchored', () => {
			const shrunkNW = applyMiniBrowserResize(start, 'nw', 500, 500, editor);
			assert.strictEqual(shrunkNW.width, MIN_MINI_BROWSER_WIDTH);
			assert.strictEqual(shrunkNW.height, MIN_MINI_BROWSER_HEIGHT);
			assert.strictEqual(shrunkNW.left + shrunkNW.width, start.left + start.width);
			assert.strictEqual(shrunkNW.top + shrunkNW.height, start.top + start.height);

			const shrunkSE = applyMiniBrowserResize(start, 'se', -500, -500, editor);
			assert.strictEqual(shrunkSE.width, MIN_MINI_BROWSER_WIDTH);
			assert.strictEqual(shrunkSE.height, MIN_MINI_BROWSER_HEIGHT);
			assert.strictEqual(shrunkSE.left, start.left);
			assert.strictEqual(shrunkSE.top, start.top);
		});
	});

	suite('normalizeMiniBrowserInput', () => {
		test('preserves explicit http and https URLs', () => {
			assert.strictEqual(normalizeMiniBrowserInput('https://github.com/microsoft/vscode'), 'https://github.com/microsoft/vscode');
			assert.strictEqual(normalizeMiniBrowserInput('http://localhost:3000/test'), 'http://localhost:3000/test');
		});

		test('prepends http for localhost and IPv4 addresses', () => {
			assert.strictEqual(normalizeMiniBrowserInput('localhost:5173'), 'http://localhost:5173/');
			assert.strictEqual(normalizeMiniBrowserInput('127.0.0.1:8080/api'), 'http://127.0.0.1:8080/api');
		});

		test('prepends https for bare domain names', () => {
			assert.strictEqual(normalizeMiniBrowserInput('github.com'), 'https://github.com/');
			assert.strictEqual(normalizeMiniBrowserInput('docs.python.org/3/library'), 'https://docs.python.org/3/library');
		});

		test('converts search terms into Google search URLs', () => {
			assert.strictEqual(normalizeMiniBrowserInput('electron webcontentsview'), 'https://www.google.com/search?q=electron%20webcontentsview');
			assert.strictEqual(normalizeMiniBrowserInput('typescript'), 'https://www.google.com/search?q=typescript');
		});

		test('falls back to home URL on empty input', () => {
			assert.strictEqual(normalizeMiniBrowserInput('   '), DEFAULT_MINI_BROWSER_HOME_URL);
		});
	});

	suite('toCleanBrowserUserAgent', () => {
		test('strips VS Code app and Electron tokens while keeping Chrome and Safari tokens', () => {
			const raw = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Code - OSS/1.149.0 Chrome/142.0.7444.52 Electron/43.8.13 Safari/537.36';
			assert.strictEqual(
				toCleanBrowserUserAgent(raw),
				'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.7444.52 Safari/537.36'
			);
		});
	});
});
