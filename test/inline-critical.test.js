// Tests for inlineCritical -- which stylesheets are found, where the CSS goes,
// and that problems stop the build instead of shipping an unstyled page.

import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { inlineCritical } from '../gulp/settings/inline-critical.js';

let dist;

const page = (head, body = '<h1 class="used">A real page with text</h1>') =>
    `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
const link = (href, rest = '') => `<link rel="stylesheet" href="${href}"${rest}>`;
const inlined = (html) => html.match(/<style data-critical>([\s\S]*?)<\/style>/)?.[1];

before(async () => {
    dist = await mkdtemp(join(tmpdir(), 'gulp-critical-'));
    await mkdir(join(dist, 'css'));
    const padding = Array.from({ length: 60 }, (_, i) => `--pad-${i}:${i}px`).join(';');
    await writeFile(
        join(dist, 'css/main.css'),
        `.used{color:red;background:url(../img/a.png);${padding}}.unused{color:blue}`,
    );
    await writeFile(join(dist, 'css/theme.css'), '.used{margin:3px}');
});

after(() => rm(dist, { recursive: true, force: true }));

describe('inlineCritical', () => {
    test('inlines used rules only and defers the stylesheet', async () => {
        const html = await inlineCritical(
            page(link('css/main.css')),
            'index.html',
            dist,
        );
        assert.match(inlined(html), /\.used/);
        assert.doesNotMatch(inlined(html), /unused/);
        assert.match(html, /<link rel="preload" as="style" href="css\/main.css">/);
        assert.match(html, /<link rel="stylesheet" href="css\/main.css">\s*<\/body>/);
        assert.equal(html.match(/rel="stylesheet"/g).length, 1);
    });

    test('resolves root-relative and page-relative links on a nested page', async () => {
        for (const href of ['/css/main.css', '../css/main.css?v=1']) {
            const html = await inlineCritical(
                page(link(href)),
                'pages/about.html',
                dist,
            );
            assert.match(inlined(html), /\.used/, href);
            assert.match(inlined(html), /\.\.\/img\/a\.png/, href);
        }
    });

    test('accepts a relative dist folder, as the build passes', async () => {
        const html = await inlineCritical(
            page(link('css/main.css')),
            'index.html',
            relative(process.cwd(), dist),
        );
        assert.match(inlined(html), /\.used/);
    });

    test('honours <base href>', async () => {
        const html = await inlineCritical(
            page(`<base href="/">${link('css/main.css')}`),
            'pages/about.html',
            dist,
        );
        assert.match(inlined(html), /url\(["']?img\/a\.png/);
    });

    test('fails when any one stylesheet is missing', async () => {
        await assert.rejects(
            inlineCritical(
                page(
                    `<style>p{margin:0}</style>${link('css/main.css')}${link('nope.css')}`,
                ),
                'index.html',
                dist,
            ),
            /Stylesheet not found: nope\.css/,
        );
    });

    test('keeps the charset in range wherever it is declared', async () => {
        const charset = '<meta id="encoding" charset="utf-8">';
        for (const head of [
            `<title>t</title><!-- note -->${charset}${link('css/main.css')}`,
            `${link('css/main.css')}<meta name="viewport" content="x">${charset}`,
        ]) {
            const html = await inlineCritical(page(head), 'index.html', dist);
            assert.ok(inlined(html).length > 1024 - 300);
            assert.ok(html.indexOf(charset) < html.indexOf('<style data-critical>'));
            assert.ok(html.indexOf(charset) + charset.length < 1024);
        }
    });

    test('keeps the order of several stylesheets', async () => {
        const html = await inlineCritical(
            page(link('css/main.css') + link('css/theme.css')),
            'index.html',
            dist,
        );
        assert.match(inlined(html), /margin:3px/);
        assert.ok(html.lastIndexOf('css/main.css') < html.lastIndexOf('css/theme.css'));
    });

    test('leaves other links alone', async () => {
        const source = page(
            link('https://cdn.example/x.css') +
                link('print.css', ' media="print"') +
                link('later.css', ' data-critical-skip') +
                `<!-- ${link('old.css')} --><noscript>${link('ns.css')}</noscript>`,
        );
        assert.equal(await inlineCritical(source, 'index.html', dist), source);
    });

    test('stops on a page that is empty until scripts run', async () => {
        const shell = '<div id="root"></div><script src="js/main.js"></script>';
        await assert.rejects(
            inlineCritical(page(link('css/main.css'), shell), 'index.html', dist),
            /data-critical-skip/,
        );
        const skipped = page(link('css/main.css', ' data-critical-skip'), shell);
        assert.equal(await inlineCritical(skipped, 'index.html', dist), skipped);
    });
});
