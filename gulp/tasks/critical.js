// === CRITICAL PATH CSS
// ============================================================================

import { Transform } from 'node:stream';
import { dirname, resolve } from 'node:path';

import gulp from 'gulp';
import { srcOrEmpty } from '../settings/stream.js';
import plumber from 'gulp-plumber';
import noop from 'gulp-noop';
import { critical } from 'critical';

import path from '../settings/paths.js';
import { handleError } from '../settings/errors.js';
import { dev } from '../settings/env.js';
import { browserSync } from '../settings/browsersync.js';

// critical puts its <style> first in <head>, ahead of <meta charset>. Browsers
// only look for that within the first 1024 bytes, so enough inlined CSS would
// push it out of range and garble non-ASCII text. Put the charset back in front.
const STYLE_THEN_CHARSET =
    /(<style data-critical[^>]*>[\s\S]*?<\/style>)(\s*<meta charset=[^>]*>)/i;

function charsetFirst(html) {
    return html.replace(STYLE_THEN_CHARSET, (_, style, charset) => charset + style);
}

// critical 9 dropped its gulp stream, so this wraps the promise API. It finds
// the stylesheets from each document's own <link> tags, resolved from where the
// page will sit in dist/ rather than from its source folder.
function inlineCritical() {
    return new Transform({
        objectMode: true,
        async transform(file, _encoding, done) {
            try {
                const { html, report } = await critical({
                    html: file.contents.toString(),
                    base: dirname(resolve(path.to.dist.root, file.relative)),
                    inline: true,
                    // Only used if critical falls back to a real browser, which
                    // it does for pages that are empty until scripts run.
                    dimensions: [
                        { height: 200, width: 500 },
                        { height: 900, width: 1200 },
                    ],
                });

                if (
                    report.stylesheetsDiscovered.length > 0 &&
                    report.engine === 'none'
                ) {
                    throw new Error(
                        `No CSS found for: ${report.stylesheetsDiscovered.join(', ')}`,
                    );
                }

                file.contents = Buffer.from(charsetFirst(html));
                done(null, file);
            } catch (err) {
                err.plugin = 'critical';
                err.file = file.relative;
                done(err);
            }
        },
    });
}

export function criticalPath() {
    return srcOrEmpty(path.to.html.files, { base: path.to.src.root })
        .pipe(plumber({ errorHandler: handleError }))
        .pipe(inlineCritical())
        .pipe(gulp.dest(path.to.dist.root))
        .pipe(dev ? browserSync.stream() : noop());
}
