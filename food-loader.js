/**
 * Food loader — morphing food silhouettes for the estimate loading state.
 *
 * Each food is a star-shaped outline sampled as N radii around the SVG
 * centre, plus up to SLOTS detail ellipses (seeds, chips, leaves, ...).
 * Every radius and ellipse property is a damped spring, so moving from one
 * food to the next overshoots a little and settles. The morph ripples round
 * the outline from a random side, and the body squashes on each change.
 * Colours come from --color-food-* tokens and blend via CSS fill transitions.
 *
 * Also drives the step text under the shape and the thin progress bar on
 * the top edge of the results card.
 *
 * API: FoodLoader.start({ photo: bool }), FoodLoader.stop()
 */
(function () {
    'use strict';

    var N = 72;                 // outline points
    var SLOTS = 8;              // detail ellipses
    var C = 50;                 // viewBox centre
    var TAU = Math.PI * 2;
    var SVG_NS = 'http://www.w3.org/2000/svg';

    var SHAPE_MS = 1900;        // time on each food
    var TEXT_MS = 2800;         // time on each step message
    var SLOW_MS = 24000;        // after this, say it is taking longer
    var WAVE_S = 0.14;          // morph ripples round the outline over this long
    var RAMP_S = 0.18;          // each point eases to its new target over this long
    var BAR_TAU = 8;            // seconds; bar is ~74% at 12s and never quite fills
    var BAR_MAX = 0.95;

    // Spring constants (stiffness, damping) — underdamped for a little overshoot
    var K_EDGE = 170, D_EDGE = 15;
    var K_DOT = 140, D_DOT = 14;
    var K_TILT = 60, D_TILT = 9;
    var K_SQUASH = 220, D_SQUASH = 12;

    var FADE_MS = parseInt((window.TOKENS && window.TOKENS.primitives.duration.slow) || '300', 10);

    var STEPS_TEXT = [
        'Reading your meal…',
        'Spotting each item…',
        'Sizing up portions…',
        'Checking typical recipes…',
        'Adding it up…',
        'Double-checking the total…',
        'Almost there…'
    ];
    var FIRST_PHOTO = 'Looking at your photo…';
    var SLOW_TEXT = 'Taking a bit longer than usual…';

    // ── Geometry helpers ──

    function angDiff(a, b) {
        var d = (a - b) % TAU;
        if (d > Math.PI) d -= TAU;
        if (d < -Math.PI) d += TAU;
        return d;
    }

    function bump(a, at, width) {
        var d = angDiff(a, at) / width;
        return Math.exp(-d * d);
    }

    function ellipseR(a, rx, ry) {
        var c = Math.cos(a), s = Math.sin(a);
        return rx * ry / Math.sqrt(ry * ry * c * c + rx * rx * s * s);
    }

    // Distance from the centre to the far side of a circle along angle a
    function circleHit(ox, oy, R, a) {
        var dx = Math.cos(a), dy = Math.sin(a);
        var px = ox - C, py = oy - C;
        var b = dx * px + dy * py;
        var disc = b * b - (px * px + py * py - R * R);
        return disc < 0 ? 0 : b + Math.sqrt(disc);
    }

    // Distance from the centre to the farthest polygon edge along angle a
    function polygonHit(pts, a) {
        var dx = Math.cos(a), dy = Math.sin(a), best = 0;
        for (var j = 0; j < pts.length; j++) {
            var p = pts[j], q = pts[(j + 1) % pts.length];
            var ex = q[0] - p[0], ey = q[1] - p[1];
            var den = dx * ey - dy * ex;
            if (Math.abs(den) < 1e-9) continue;
            var px = p[0] - C, py = p[1] - C;
            var t = (px * ey - py * ex) / den;
            var u = (px * dy - py * dx) / den;
            if (t > 0 && u >= 0 && u <= 1 && t > best) best = t;
        }
        return best;
    }

    function arc(cx, cy, rx, ry, a0, a1, steps) {
        var pts = [];
        for (var i = 0; i <= steps; i++) {
            var a = a0 + (a1 - a0) * i / steps;
            pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
        }
        return pts;
    }

    // Circular [1 2 1] blur to round off corners
    function smooth(r, passes) {
        for (var p = 0; p < passes; p++) {
            var out = [];
            for (var i = 0; i < N; i++) {
                out.push((r[(i - 1 + N) % N] + 2 * r[i] + r[(i + 1) % N]) / 4);
            }
            r = out;
        }
        return r;
    }

    function sample(fn, rotDeg, passes) {
        var rot = (rotDeg || 0) * Math.PI / 180;
        var r = [];
        for (var i = 0; i < N; i++) r.push(fn(i / N * TAU - rot));
        return smooth(r, passes);
    }

    // Rotate detail ellipses [cx, cy, rx, ry, rotDeg, colour] about the centre
    function rotateDetails(list, deg) {
        var a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
        return list.map(function (d) {
            var x = d[0] - C, y = d[1] - C;
            return [C + x * c - y * s, C + x * s + y * c, d[2], d[3], d[4] + deg, d[5]];
        });
    }

    // ── Foods ──
    // Angles are SVG-style: 0 = right, +PI/2 = down, -PI/2 = up.

    var UP = -Math.PI / 2, DOWN = Math.PI / 2;

    var carrotPhi = Math.atan2(28 - 82, 70 - 20);

    var FOODS = [
        {   // Apple
            color: 'apple', tilt: -4,
            r: sample(function (a) {
                return 31 + 2.5 * Math.cos(2 * a) - 1.5 * Math.sin(a) -
                    7 * bump(a, UP, 0.28) - 2.5 * bump(a, DOWN, 0.25);
            }, 0, 1),
            details: [
                [51, 21, 2, 6, 12, 'brown'],
                [59, 18, 6.5, 3, -28, 'leaf'],
                [38, 40, 5, 3, -35, 'shine']
            ]
        },
        {   // Lemon
            color: 'yellow', tilt: 3,
            r: sample(function (a) {
                return ellipseR(a, 33, 23) + 6 * bump(a, 0, 0.16) + 6 * bump(a, Math.PI, 0.16);
            }, -20, 1),
            details: [
                [40, 41, 7, 3, -20, 'shine']
            ]
        },
        {   // Avocado half
            color: 'skin', tilt: -2,
            r: sample(function (a) {
                return Math.max(circleHit(50, 60, 25, a), circleHit(50, 33, 16, a));
            }, -18, 2),
            details: rotateDetails([
                [50, 59, 20, 21, 0, 'flesh'],
                [50, 36, 12, 13, 0, 'flesh'],
                [50, 62, 10, 11, 0, 'brown']
            ], -18)
        },
        {   // Donut
            color: 'pink', tilt: 5,
            r: sample(function (a) {
                return 32 + 1.2 * Math.sin(6 * a + 0.5) + 0.8 * Math.sin(9 * a);
            }, 0, 1),
            details: [
                [50, 50, 10, 10, 0, 'surface'],
                [36, 36, 3.2, 1, 30, 'yellow'],
                [60, 32, 3.2, 1, -40, 'blue'],
                [68, 52, 3.2, 1, 70, 'cream'],
                [58, 68, 3.2, 1, 10, 'yellow'],
                [38, 64, 3.2, 1, -60, 'blue'],
                [30, 50, 3.2, 1, 80, 'cream']
            ]
        },
        {   // Chocolate chip cookie
            color: 'golden', tilt: -3,
            r: sample(function (a) {
                return 32 + 1.6 * Math.sin(7 * a) + 1.1 * Math.sin(11 * a + 2) + 0.8 * Math.sin(3 * a + 1);
            }, 0, 1),
            details: [
                [40, 38, 4, 3.5, 20, 'brown'],
                [60, 36, 3.5, 3, 0, 'brown'],
                [55, 55, 4.5, 3.5, -15, 'brown'],
                [37, 58, 3.5, 3, 30, 'brown'],
                [66, 58, 3, 2.5, 0, 'brown']
            ]
        },
        {   // Carrot
            color: 'orange', tilt: 2,
            r: smooth(sample(function (a) {
                return polygonHit([[20, 82]].concat(arc(70, 28, 14, 14, carrotPhi - Math.PI / 2, carrotPhi + Math.PI / 2, 14)), a);
            }, 0, 0), 2),
            details: [
                [83, 13, 8, 2.4, -47, 'leaf'],
                [78, 12, 7.5, 2.2, -80, 'leaf'],
                [87, 18, 7.5, 2.2, -15, 'leaf'],
                [43, 58, 4, 1, 43, 'golden'],
                [51, 49, 5, 1.1, 43, 'golden'],
                [60, 39, 6, 1.2, 43, 'golden']
            ]
        },
        {   // Egg
            color: 'egg', tilt: -5,
            r: sample(function (a) {
                return ellipseR(a, 25 * (1 + 0.1 * Math.sin(a)), 31);
            }, 0, 1),
            details: [
                [41, 38, 5, 7, -20, 'shine']
            ]
        },
        {   // Strawberry
            color: 'berry', tilt: 4,
            r: sample(function (a) {
                var s = Math.sin(a);
                var r = ellipseR(a, 29, 28);
                r *= s > 0 ? 1 + 0.18 * s * s * s : 1 - 0.06 * s * s;
                return r + 3 * bump(a, DOWN, 0.25);
            }, 0, 1),
            details: [
                [41, 24, 8, 3, -20, 'leaf'],
                [59, 24, 8, 3, 20, 'leaf'],
                [50, 20, 3, 7, 0, 'leaf'],
                [40, 42, 1.4, 2.2, 10, 'yellow'],
                [58, 40, 1.4, 2.2, -10, 'yellow'],
                [49, 54, 1.4, 2.2, 0, 'yellow'],
                [62, 58, 1.4, 2.2, -15, 'yellow'],
                [38, 60, 1.4, 2.2, 15, 'yellow']
            ]
        },
        {   // Burger
            color: 'bun', tilt: -2,
            r: smooth(sample(function (a) {
                var pts = arc(50, 46, 34, 28, Math.PI, TAU, 20)
                    .concat([[84, 64]])
                    .concat(arc(76, 64, 8, 8, 0, Math.PI / 2, 6))
                    .concat(arc(24, 64, 8, 8, Math.PI / 2, Math.PI, 6));
                return polygonHit(pts, a);
            }, 0, 0), 1),
            details: [
                [50, 50, 37, 3.5, 0, 'leaf'],
                [50, 57, 36, 5, 0, 'brown'],
                [40, 30, 2.4, 1.3, -20, 'cream'],
                [54, 25, 2.4, 1.3, 15, 'cream'],
                [64, 33, 2.4, 1.3, -10, 'cream']
            ]
        },
        {   // Pizza slice
            color: 'yellow', tilt: 3,
            r: smooth(sample(function (a) {
                return polygonHit(arc(50, 36, 34, 18, Math.PI + 0.25, TAU - 0.25, 18).concat([[50, 86]]), a);
            }, 0, 0), 2),
            details: [
                [50, 25, 25, 6, 0, 'bun'],
                [42, 42, 5.5, 5.5, 0, 'apple'],
                [58, 45, 5, 5, 0, 'apple'],
                [50, 61, 4.5, 4.5, 0, 'apple']
            ]
        }
    ];

    function colorVar(name) {
        return name === 'surface' ? 'var(--color-bg-surface)' : 'var(--color-food-' + name + ')';
    }

    // ── State ──

    var els = null;
    var running = false;
    var reduced = false;
    var rafId = null;
    var intervalId = null;
    var swapTimer = null;
    var t0 = 0, lastT = 0;
    var foodIdx = 0, shapesShown = 0;
    var stepShown = -1;
    var photo = false;

    var cur = [], vel = [], from = [], to = [], delay = [];
    var switchAt = 0;
    var dots = [];
    var tilt = { x: 0, v: 0, target: 0 };
    var squash = { x: 1, v: 0 };

    function initEls() {
        if (els) return els;
        var state = document.getElementById('loading-state');
        if (!state) return null;
        var svg = state.querySelector('.food-loader');
        var body = svg.querySelector('.food-loader-body');
        els = {
            state: state,
            body: body,
            shape: body.querySelector('.food-loader-shape'),
            shadow: svg.querySelector('.food-loader-shadow'),
            text: state.querySelector('.loading-text'),
            bar: document.getElementById('loading-bar')
        };
        els.barFill = els.bar ? els.bar.querySelector('.loading-bar-fill') : null;
        for (var i = 0; i < SLOTS; i++) {
            var e = document.createElementNS(SVG_NS, 'ellipse');
            e.setAttribute('class', 'food-loader-detail');
            body.appendChild(e);
            dots.push({
                el: e,
                cur: [C, C, 0, 0, 0], vel: [0, 0, 0, 0, 0],
                from: [C, C, 0, 0, 0], target: [C, C, 0, 0, 0]
            });
        }
        return els;
    }

    function setFood(idx, snap) {
        var food = FOODS[idx];
        var waveAngle = Math.random() * TAU;
        for (var i = 0; i < N; i++) {
            from[i] = to[i] === undefined ? 0 : to[i];
            to[i] = food.r[i];
            var a = i / N * TAU;
            delay[i] = WAVE_S * (1 - Math.cos(angDiff(a, waveAngle))) / 2;
            if (snap) { cur[i] = to[i]; vel[i] = 0; }
        }
        switchAt = (performance.now() - t0) / 1000;

        for (var s = 0; s < SLOTS; s++) {
            var d = dots[s], det = food.details[s];
            d.from = d.target.slice();
            if (det) {
                // A hidden slot grows in place instead of sliding across
                if (d.cur[2] < 0.5 || snap) {
                    d.cur[0] = det[0]; d.cur[1] = det[1]; d.cur[4] = det[4];
                    d.from = [det[0], det[1], 0, 0, det[4]];
                }
                d.target = [det[0], det[1], det[2], det[3], det[4]];
                d.el.style.fill = colorVar(det[5]);
            } else {
                d.target = [d.cur[0], d.cur[1], 0, 0, d.cur[4]];
            }
            if (snap) {
                d.cur = d.target.slice();
                d.from = d.target.slice();
                d.vel = [0, 0, 0, 0, 0];
            }
        }

        els.shape.style.fill = colorVar(food.color);
        tilt.target = food.tilt;
        if (snap) { tilt.x = tilt.target; tilt.v = 0; }
        else squash.v -= 2.2;
    }

    function spring(x, v, target, k, d, dt) {
        v += (k * (target - x) - d * v) * dt;
        return [x + v * dt, v];
    }

    function step(dt, t) {
        var since = t - switchAt, res, i, j;
        for (i = 0; i < N; i++) {
            // Each point eases from the old target to the new one once the wave reaches it
            var k = Math.min(1, Math.max(0, (since - delay[i]) / RAMP_S));
            k = k * k * (3 - 2 * k);
            var target = from[i] + (to[i] - from[i]) * k;
            res = spring(cur[i], vel[i], target, K_EDGE, D_EDGE, dt);
            cur[i] = res[0]; vel[i] = res[1];
        }
        // Details follow the outline, starting once the wave is halfway round
        var kd = Math.min(1, Math.max(0, (since - WAVE_S / 2) / RAMP_S));
        kd = kd * kd * (3 - 2 * kd);
        for (i = 0; i < SLOTS; i++) {
            var dot = dots[i];
            for (j = 0; j < 5; j++) {
                var goal = dot.from[j] + (dot.target[j] - dot.from[j]) * kd;
                res = spring(dot.cur[j], dot.vel[j], goal, K_DOT, D_DOT, dt);
                dot.cur[j] = res[0]; dot.vel[j] = res[1];
            }
        }
        res = spring(tilt.x, tilt.v, tilt.target, K_TILT, D_TILT, dt);
        tilt.x = res[0]; tilt.v = res[1];
        res = spring(squash.x, squash.v, 1, K_SQUASH, D_SQUASH, dt);
        squash.x = res[0]; squash.v = res[1];
    }

    // Closed Catmull-Rom spline through the outline points
    function outlinePath() {
        var pts = [];
        for (var i = 0; i < N; i++) {
            var a = i / N * TAU, r = Math.max(0, cur[i]);
            pts.push([C + r * Math.cos(a), C + r * Math.sin(a)]);
        }
        var d = 'M' + pts[0][0].toFixed(2) + ' ' + pts[0][1].toFixed(2);
        for (var k = 0; k < N; k++) {
            var p0 = pts[(k - 1 + N) % N], p1 = pts[k], p2 = pts[(k + 1) % N], p3 = pts[(k + 2) % N];
            d += 'C' + (p1[0] + (p2[0] - p0[0]) / 6).toFixed(2) + ' ' + (p1[1] + (p2[1] - p0[1]) / 6).toFixed(2) +
                ' ' + (p2[0] - (p3[0] - p1[0]) / 6).toFixed(2) + ' ' + (p2[1] - (p3[1] - p1[1]) / 6).toFixed(2) +
                ' ' + p2[0].toFixed(2) + ' ' + p2[1].toFixed(2);
        }
        return d + 'Z';
    }

    function render(t) {
        els.shape.setAttribute('d', outlinePath());
        for (var i = 0; i < SLOTS; i++) {
            var c = dots[i].cur;
            var rx = Math.max(0, c[2]), ry = Math.max(0, c[3]);
            var e = dots[i].el;
            e.setAttribute('cx', c[0].toFixed(2));
            e.setAttribute('cy', c[1].toFixed(2));
            e.setAttribute('rx', rx.toFixed(2));
            e.setAttribute('ry', ry.toFixed(2));
            e.setAttribute('transform', 'rotate(' + c[4].toFixed(2) + ' ' + c[0].toFixed(2) + ' ' + c[1].toFixed(2) + ')');
        }
        var bob = reduced ? 0 : Math.sin(t * 2.6) * 1.6;
        var sy = squash.x, sx = 2 - squash.x;
        els.body.setAttribute('transform',
            'translate(0 ' + bob.toFixed(2) + ') rotate(' + tilt.x.toFixed(2) + ' 50 50) ' +
            'translate(50 86) scale(' + sx.toFixed(3) + ' ' + sy.toFixed(3) + ') translate(-50 -86)');
        els.shadow.setAttribute('rx', (22 + bob * 1.5).toFixed(2));
    }

    function setText(txt) {
        var el = els.text;
        if (!el || el.textContent === txt) return;
        clearTimeout(swapTimer);
        if (reduced) { el.textContent = txt; return; }
        el.classList.add('is-swapping');
        swapTimer = setTimeout(function () {
            el.textContent = txt;
            el.classList.remove('is-swapping');
        }, FADE_MS);
    }

    function textFor(i) {
        if (i === 0 && photo) return FIRST_PHOTO;
        return STEPS_TEXT[i];
    }

    // Timing shared by both modes: messages, food changes, progress bar
    function schedule(t) {
        var ms = t * 1000;
        var si = Math.min(STEPS_TEXT.length - 1, Math.floor(ms / TEXT_MS));
        if (ms > SLOW_MS) {
            setText(SLOW_TEXT);
        } else if (si !== stepShown) {
            stepShown = si;
            setText(textFor(si));
            // Reduced motion: food swaps only with the message, with no morph
            if (reduced && si > 0) {
                foodIdx = (foodIdx + 1) % FOODS.length;
                setFood(foodIdx, true);
                render(t);
            }
        }
        if (!reduced) {
            var want = Math.floor(ms / SHAPE_MS) + 1;
            if (want > shapesShown) {
                shapesShown = want;
                if (want > 1) {
                    foodIdx = (foodIdx + 1) % FOODS.length;
                    setFood(foodIdx, false);
                }
            }
        }
        if (els.barFill) {
            var p = BAR_MAX * (1 - Math.exp(-t / BAR_TAU));
            els.barFill.style.transform = 'scaleX(' + p.toFixed(4) + ')';
        }
    }

    function frame(now) {
        if (!running) return;
        // Loading state hidden by another path (error, collapse) — stop drawing
        if (els.state.classList.contains('hidden')) { halt(); return; }
        var t = (now - t0) / 1000;
        var dt = Math.min(0.05, Math.max(0, (now - lastT) / 1000));
        lastT = now;
        schedule(t);
        step(dt / 2, t);
        step(dt / 2, t);
        render(t);
        rafId = requestAnimationFrame(frame);
    }

    function tickReduced() {
        if (!running) return;
        if (els.state.classList.contains('hidden')) { halt(); return; }
        schedule((performance.now() - t0) / 1000);
    }

    function halt() {
        running = false;
        if (rafId) cancelAnimationFrame(rafId);
        if (intervalId) clearInterval(intervalId);
        rafId = null; intervalId = null;
    }

    function start(opts) {
        if (!initEls()) return;
        halt();
        clearTimeout(swapTimer);
        opts = opts || {};
        photo = !!opts.photo;
        reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

        t0 = performance.now();
        lastT = t0;
        stepShown = 0;
        shapesShown = 1;
        foodIdx = Math.floor(Math.random() * FOODS.length);

        els.text.classList.remove('is-swapping');
        els.text.textContent = textFor(0);

        if (els.bar) {
            els.bar.classList.remove('hidden', 'is-done');
            els.barFill.style.transform = 'scaleX(0)';
        }

        // Grow the first food from a point (instantly with reduced motion)
        for (var i = 0; i < N; i++) { cur[i] = 0; vel[i] = 0; to[i] = 0; }
        for (var s = 0; s < SLOTS; s++) {
            dots[s].cur = [C, C, 0, 0, 0];
            dots[s].target = [C, C, 0, 0, 0];
            dots[s].vel = [0, 0, 0, 0, 0];
        }
        squash.x = 1; squash.v = 0;
        setFood(foodIdx, reduced);
        tilt.x = tilt.target; tilt.v = 0;
        render(0);

        running = true;
        if (reduced) {
            intervalId = setInterval(tickReduced, 250);
        } else {
            rafId = requestAnimationFrame(frame);
        }
    }

    // Finish: fill the bar, fade it out, stop the animation
    function stop() {
        if (!els) return;
        var wasRunning = running || (els.bar && !els.bar.classList.contains('is-done') && !els.bar.classList.contains('hidden'));
        halt();
        if (wasRunning && els.bar) els.bar.classList.add('is-done');
    }

    window.FoodLoader = { start: start, stop: stop };
})();
