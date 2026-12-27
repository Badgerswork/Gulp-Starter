// === CRITICAL PATH CSS
// ============================================================================

import { Transform } from 'node:stream';

import gulp from 'gulp';
import { srcOrEmpty } from '../settings/stream.js';
import plumber from 'gulp-plumber';
import noop from 'gulp-noop';

import path from '../settings/paths.js';
import { handleError } from '../settings/errors.js';
import { dev } from '../settings/env.js';
import { browserSync } from '../settings/browsersync.js';
import { inlineCritical } from '../settings/inline-critical.js';

// critical 9 dropped its gulp stream, so this wraps the promise API.
function inlineStream() {
    return new Transform({
        objectMode: true,
        async transform(file, _encoding, done) {
            try {
                const html = await inlineCritical(
                    file.contents.toString(),
                    file.relative,
                    path.to.dist.root,
                );
                file.contents = Buffer.from(html);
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
        .pipe(inlineStream())
        .pipe(gulp.dest(path.to.dist.root))
        .pipe(dev ? browserSync.stream() : noop());
}
