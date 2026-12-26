// Reads the `perigauge status --json` contract (schema 1) and turns it into
// what the interface shows. No Shell imports, so tests can run it with gjs.
// The rules match frontends/plasma/package/contents/ui/main.qml.

// Shown as a hint, never run; install.sh keeps a copy of the rule there.
export const UDEV_COMMAND = 'sudo install -m 644 "${XDG_DATA_HOME:-$HOME/.local/share}/perigauge/70-perigauge.rules" /etc/udev/rules.d/ && sudo udevadm control --reload && sudo udevadm trigger --subsystem-match=hidraw';

const isNum = v => typeof v === 'number' && Number.isFinite(v);
const list = v => Array.isArray(v) ? v.filter(x => x !== null && typeof x === 'object') : [];

/** Snapshot from the program's output; throws an Error with a text for people. */
export function parse(text) {
    let data;
    try {
        data = JSON.parse(text);
    } catch {
        throw new Error(text.trim() === '' ? 'perigauge returned no output' : 'perigauge returned invalid JSON');
    }
    if (data?.schema !== 1)
        throw new Error(`Unsupported perigauge output (schema ${data?.schema ?? '?'}, expected 1). Update the extension or perigauge.`);
    return {
        generatedAt: data.generated_at,
        devices: list(data.devices).filter(d => d.hidden !== true),
        issues: list(data.issues),
    };
}

const KIND_ICONS = {
    mouse: 'input-mouse-symbolic',
    keyboard: 'input-keyboard-symbolic',
    earbuds: 'audio-headphones-symbolic',
    headset: 'audio-headset-symbolic',
    touchpad: 'input-touchpad-symbolic',
    gamepad: 'input-gaming-symbolic',
};
const LEVEL_WORDS = {critical: 'Critical', low: 'Low', good: 'Good', full: 'Full'};
const LEVEL_SEVERITY = {critical: 'critical', low: 'warn', good: 'ok', full: 'ok'};
const SEVERITY_WORDS = {critical: 'Critical', warn: 'Low', ok: 'Good', unknown: 'Unknown level'};
const COMPONENT_WORDS = {left: 'Left', right: 'Right', case: 'Case'};
const ERROR_WORDS = {
    'asleep': 'Asleep — move it to wake',
    'permission-denied': 'Permission denied',
    'waiting-for-status': 'Waiting for status',
    'no-battery-info': 'No battery information',
    'protocol-error': 'Protocol error',
    'invalid-reading': 'Invalid reading',
    'gone': 'Device disconnected',
};

function severityOf(percent, level) {
    if (percent !== null)
        return percent <= 10 ? 'critical' : percent <= 20 ? 'warn' : 'ok';
    return LEVEL_SEVERITY[level] ?? 'unknown';
}

export function relativeTime(seconds, nowSeconds) {
    if (!isNum(seconds))
        return 'never';
    const age = Math.max(0, Math.round(nowSeconds - seconds));
    if (age < 60)
        return 'just now';
    if (age < 3600)
        return `${Math.floor(age / 60)} min ago`;
    if (age < 86400)
        return `${Math.floor(age / 3600)} h ago`;
    return `${Math.floor(age / 86400)} d ago`;
}

/** Everything the interface needs to know about one device. */
export function describe(device, nowSeconds) {
    const battery = device.battery ?? {};
    const name = String(device.name ?? device.id ?? '');
    const absent = device.present === false;
    const stale = device.stale === true;
    const error = device.error ? ERROR_WORDS[device.error] ?? String(device.error) : '';

    const parts = list(device.components).map(c => {
        const percent = isNum(c.percent) ? Math.round(c.percent) : null;
        return {
            id: c.id,
            label: COMPONENT_WORDS[c.id] ?? String(c.id),
            percent,
            text: percent === null ? '—' : `${percent}%`,
            severity: severityOf(percent, null),
            charging: c.charging === 'charging',
        };
    });
    // The case does not count: earbuds are as charged as their lowest side.
    const sides = parts.filter(p => p.id !== 'case' && p.percent !== null);
    let percent = null;
    if (sides.length > 0)
        percent = Math.min(...sides.map(p => p.percent));
    else if (isNum(battery.percent))
        percent = Math.round(battery.percent);

    const estimated = battery.estimated === true && sides.length === 0;
    const severity = severityOf(percent, battery.level);
    const charging = battery.charging === 'charging' || sides.some(p => p.charging);
    let text = '—';
    if (percent !== null)
        text = `${percent}%`;
    else if (LEVEL_WORDS[battery.level])
        text = LEVEL_WORDS[battery.level];
    if (estimated && text !== '—')
        text = `~${text}`;

    let state = SEVERITY_WORDS[severity];
    if (charging)
        state = severity === 'warn' || severity === 'critical' ? `Charging · ${state}` : 'Charging';
    else if (battery.charging === 'full')
        state = 'Fully charged';
    if (absent)
        state = 'Out of range';
    else if (stale)
        state = `Last known reading · ${SEVERITY_WORDS[severity]}`;

    const updated = relativeTime(device.updated_at, nowSeconds);
    const icon = KIND_ICONS[device.kind] ?? 'battery-symbolic';
    const shared = {absent, stale, icon};
    return {
        ...shared, name, percent, text, severity, charging, estimated, state, error,
        detail: [device.via || device.link, `updated ${updated}`].filter(Boolean).join(' · '),
        parts: parts.map(p => ({
            ...p, ...shared, estimated: false,
            icon: p.id === 'case' ? 'battery-symbolic' : icon,
        })),
        spoken: [
            name,
            ...parts.length > 0
                ? parts.map(p => `${p.label} ${p.percent === null ? 'unknown' : `${p.percent} percent`}`)
                : [percent !== null ? `${percent} percent` : `${LEVEL_WORDS[battery.level] ?? 'unknown'} level`],
            state, `updated ${updated}`, error,
        ].filter(Boolean).join(', '),
    };
}

/** One meter per battery: each side of the earbuds counts. */
const metersOf = devices => devices.flatMap(d => d.parts.length > 0
    ? d.parts.map(p => ({...p, text: `${p.label[0]} ${p.text}`}))
    : [d]);

// Without a percentage, a low or critical level still ranks as low.
const rank = m => (m.absent ? 1000 : 0) + (m.percent ?? {critical: 10, warn: 20, ok: 100}[m.severity] ?? 101);

const PANEL_LIMIT = 6;

/**
 * Meters for the top bar: "all" batteries, the "lowest" one, or none ("icon").
 * The bar is short, so only the lowest ones stay when there are too many;
 * `more` says how many were left out.
 */
export function panelMeters(devices, mode) {
    if (mode === 'icon')
        return {meters: [], more: 0};
    const all = metersOf(devices);
    const lowest = [...all].sort((a, b) => rank(a) - rank(b));
    if (mode === 'lowest')
        return {meters: lowest.slice(0, 1), more: 0};
    const kept = new Set(lowest.slice(0, PANEL_LIMIT));
    return {meters: all.filter(m => kept.has(m)), more: all.length - kept.size};
}

/** Worst severity among the meters of devices in range. */
export function worstSeverity(devices) {
    const all = metersOf(devices.filter(d => !d.absent)).map(m => m.severity);
    return ['critical', 'warn'].find(s => all.includes(s)) ?? 'ok';
}
