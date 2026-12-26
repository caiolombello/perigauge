// Run with: gjs -m frontends/gnome/tests/model.js
import {describe, panelMeters, parse, relativeTime, worstSeverity} from '../perigauge@caiolombello.github.io/model.js';

const NOW = 1_000_000;
let failures = 0;

function test(name, body) {
    try {
        body();
        print(`ok    ${name}`);
    } catch (error) {
        failures++;
        printerr(`FAIL  ${name}: ${error.message}`);
    }
}

function equal(actual, expected) {
    const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)];
    if (a !== b)
        throw new Error(`got ${a}, expected ${b}`);
}

function fails(text, message) {
    try {
        parse(text);
    } catch (error) {
        if (!error.message.includes(message))
            throw new Error(`got "${error.message}", expected "${message}"`, {cause: error});
        return;
    }
    throw new Error('parse did not fail');
}

const device = (battery, extra = {}) => ({
    id: 'x', name: 'Example', kind: 'mouse', link: 'bluetooth', via: null, present: true, stale: false,
    hidden: false, error: null, updated_at: NOW - 120, components: [],
    battery: {percent: null, level: null, charging: 'discharging', estimated: false, ...battery}, ...extra,
});
const show = (...args) => describe(device(...args), NOW);
const earbuds = (left, right, box) => show({percent: left}, {
    kind: 'earbuds',
    components: [['left', left], ['right', right], ['case', box]].map(([id, percent]) =>
        ({id, percent, charging: id === 'case' ? 'charging' : 'discharging'})),
});

test('hidden devices are left out', () => {
    const snapshot = parse(JSON.stringify({
        schema: 1, generated_at: NOW, issues: [{code: 'a', detail: 'b'}],
        devices: [device({percent: 5}), device({percent: 9}, {hidden: true})],
    }));
    equal([snapshot.devices.length, snapshot.issues.length, snapshot.generatedAt], [1, 1, NOW]);
});
test('unusable output has a text for people', () => {
    fails('', 'no output');
    fails('Segmentation fault', 'invalid JSON');
    fails('{"schema":2}', 'schema 2, expected 1');
    fails('null', 'schema ?');
});
test('severity limits', () => {
    equal([0, 10, 11, 20, 21, 100].map(percent => show({percent}).severity),
        ['critical', 'critical', 'warn', 'warn', 'ok', 'ok']);
    equal(show({percent: 0}).text, '0%');
});
test('coarse and unknown levels never become a percentage', () => {
    const low = show({level: 'low'});
    equal([low.percent, low.text, low.severity], [null, 'Low', 'warn']);
    const none = show({});
    equal([none.percent, none.text, none.severity, none.state], [null, '—', 'unknown', 'Unknown level']);
});
test('estimated readings are marked', () => equal(show({percent: 64, estimated: true}).text, '~64%'));
test('charging does not hide a low battery', () => {
    equal(show({percent: 12, charging: 'charging'}).state, 'Charging · Low');
    equal(show({percent: 60, charging: 'charging'}).state, 'Charging');
    equal(show({percent: 100, charging: 'full'}).state, 'Fully charged');
});
test('stale and absent readings say so', () => {
    equal(show({percent: 50}, {stale: true, error: 'asleep'}).error, 'Asleep — move it to wake');
    equal(show({percent: 50}, {stale: true}).state, 'Last known reading · Good');
    equal(show({percent: 50}, {present: false, stale: true}).state, 'Out of range');
});
test('earbuds follow their lowest side, not the case', () => {
    const buds = earbuds(52, 48, 5);
    equal([buds.percent, buds.severity, buds.charging, buds.parts.map(p => p.text)], [48, 'ok', false, ['52%', '48%', '5%']]);
    equal(buds.spoken, 'Example, Left 52 percent, Right 48 percent, Case 5 percent, Good, updated 2 min ago');
});
test('top bar modes', () => {
    const devices = [show({percent: 70}), earbuds(52, 8, 90), show({percent: 3}, {present: false})];
    const texts = mode => panelMeters(devices, mode).meters.map(m => m.text);
    equal(texts('all'), ['70%', 'L 52%', 'R 8%', 'C 90%', '3%']);
    equal(texts('lowest'), ['R 8%']);
    equal(texts('icon'), []);
    equal(panelMeters([], 'lowest'), {meters: [], more: 0});
    equal(panelMeters([show({percent: 40}), show({level: 'critical'})], 'lowest').meters[0].text, 'Critical');
});
test('a crowded top bar keeps the lowest batteries, in order', () => {
    const {meters, more} = panelMeters([90, 80, 70, 60, 50, 40, 30, 5].map(percent => show({percent})), 'all');
    equal([meters.map(m => m.percent), more], [[70, 60, 50, 40, 30, 5], 2]);
});
test('worst severity ignores devices out of range', () => {
    equal(worstSeverity([show({percent: 15}), show({percent: 1}, {present: false})]), 'warn');
    equal(worstSeverity([earbuds(50, 50, 5)]), 'critical');
    equal(worstSeverity([]), 'ok');
});
test('relative time', () => {
    equal([5, -30, 60, 7200, 200000].map(age => relativeTime(NOW - age, NOW)),
        ['just now', 'just now', '1 min ago', '2 h ago', '2 d ago']);
    equal(relativeTime(null, NOW), 'never');
});

if (failures > 0)
    throw new Error(`${failures} test(s) failed`);
