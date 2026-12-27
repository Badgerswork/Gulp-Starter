// === CRITICAL CSS INLINER
// ============================================================================
// critical extracts the CSS; this decides which stylesheets to feed it and where
// the result goes. critical's own `inline` option is not used, because it puts
// the CSS ahead of <meta charset>, skips missing stylesheets silently, and looks
// for /css/main.css beside the page rather than at the site root.

import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { critical } from 'critical';

// Comments, scripts and <noscript> are matched first so that a <link> inside
// one is passed over rather than mistaken for a live stylesheet.
const LINK_OR_SKIP =
    /<!--[\s\S]*?-->|<(script|noscript|template)\b[\s\S]*?<\/\1\s*>|<link\b[^>]*>/gi;
const CHARSET = /<meta\b[^>]*\bcharset\s*=[^>]*>/i;
const STYLE_BLOCK = /<style\b[\s\S]*?<\/style\s*>/gi;

// Never requested. It only gives relative links something to resolve against.
const SITE = 'http://site.invalid/';

function attribute(tag, name) {
    const match = tag.match(
        new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'),
    );
    return match ? (match[1] ?? match[2] ?? match[3]) : undefined;
}

// Stylesheets that live in dist/ and apply to the screen. Print sheets, ones on
// another host and any marked data-critical-skip are left exactly as they are.
function localStylesheets(html, documentUrl) {
    return [...html.matchAll(LINK_OR_SKIP)].flatMap(({ 0: tag, index }) => {
        const href = attribute(tag, 'href');
        const media = attribute(tag, 'media') ?? 'all';

        if (!/^<link/i.test(tag) || !href) return [];
        if (attribute(tag, 'rel')?.toLowerCase() !== 'stylesheet') return [];
        if (!/^(all|screen)?$/i.test(media.trim())) return [];
        if (/\sdata-critical-skip\b/i.test(tag)) return [];

        const url = new URL(href, documentUrl);
        if (url.origin !== documentUrl.origin) return [];

        return [{ tag, index, href, pathname: decodeURIComponent(url.pathname) }];
    });
}

async function extract(html, css, base, hasRules) {
    const jsOnly = new Error(
        'This page is empty until its scripts run, so there is nothing to match ' +
            'CSS against. Add data-critical-skip to its stylesheet links to leave ' +
            'the page as it is.',
    );

    let result;
    try {
        result = await critical({ html, css, base });
    } catch (err) {
        // critical turns to a browser for such pages. That cannot work here: it
        // has no URL to load the page from, so relative scripts never run.
        throw /playwright/i.test(err.message) ? jsOnly : err;
    }
    if (result.report.engine === 'render') throw jsOnly;

    // critical skips a file it cannot read without saying so.
    if (hasRules && result.report.bytes.stylesheets === 0) {
        throw new Error(`critical could not read ${css.join(', ')}`);
    }

    return result.css;
}

/**
 * Inline the CSS a page uses and stop its stylesheets blocking first paint.
 *
 * @param {string} html
 * @param {string} pagePath  path of the page relative to distRoot
 * @param {string} distRoot
 */
export async function inlineCritical(html, pagePath, distRoot) {
    // critical resolves the files below against its own base, so a relative
    // distRoot would be applied twice.
    const root = resolve(distRoot);
    const pageUrl = new URL(pagePath.replaceAll('\\', '/'), SITE);
    const baseTag = html.match(/<base\b[^>]*>/i)?.[0];
    const documentUrl = new URL((baseTag && attribute(baseTag, 'href')) ?? '', pageUrl);

    const sheets = localStylesheets(html, documentUrl);
    if (sheets.length === 0) return html;

    const files = sheets.map(({ pathname }) => join(root, pathname));
    const contents = await Promise.all(
        files.map((file, i) =>
            readFile(file).catch(() => {
                throw new Error(`Stylesheet not found: ${sheets[i].href} (${file})`);
            }),
        ),
    );

    // critical would load any links and <style> blocks it finds on top of the
    // files passed here, and emit their rules twice.
    const css = await extract(
        html.replace(LINK_OR_SKIP, '').replace(STYLE_BLOCK, ''),
        files.map((file) => file.replaceAll('\\', '/')),
        join(root, decodeURIComponent(new URL('.', documentUrl).pathname)),
        contents.some((content) => content.length > 0),
    );

    // Browsers only look for the charset in the first 1024 bytes, so the inlined
    // CSS must never come before it.
    const charset = html.match(CHARSET);
    const styleAt = Math.max(
        sheets[0].index,
        charset ? charset.index + charset[0].length : 0,
    );

    const preload = (tag) =>
        tag.replace(
            /\srel\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i,
            ' rel="preload" as="style"',
        );
    const bodyEnd = html.toLowerCase().lastIndexOf('</body');

    const edits = [
        ...sheets.map(({ tag, index }) => ({
            index,
            length: tag.length,
            text: preload(tag),
        })),
        { index: styleAt, length: 0, text: `<style data-critical>${css}</style>` },
        {
            index: bodyEnd === -1 ? html.length : bodyEnd,
            length: 0,
            text: sheets.map(({ tag }) => `${tag}\n`).join(''),
        },
    ];

    // Last edit first, so earlier positions stay valid. At a shared position the
    // style goes in after the link is replaced, which puts it in front.
    return edits
        .sort((a, b) => b.index - a.index || b.length - a.length)
        .reduce(
            (out, { index, length, text }) =>
                out.slice(0, index) + text + out.slice(index + length),
            html,
        );
}
