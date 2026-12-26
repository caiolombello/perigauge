import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import * as Model from './model.js';

const COMMAND_TIMEOUT_SECONDS = 30;

/** Runs the perigauge program without blocking the Shell. */
class Reader {
    #cancellable = new Gio.Cancellable();

    /** Output of `perigauge status --json`; null once the reader is closed. */
    async read(refresh) {
        const local = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'perigauge']);
        const program = GLib.file_test(local, GLib.FileTest.IS_EXECUTABLE)
            ? local : GLib.find_program_in_path('perigauge');
        if (!program)
            throw new Error('perigauge is not installed (looked in ~/.local/bin and PATH)');

        const process = Gio.Subprocess.new(
            [program, 'status', '--json', ...refresh ? ['--refresh'] : []],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        let timedOut = false;
        let timeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, COMMAND_TIMEOUT_SECONDS, () => {
            timeout = 0;
            timedOut = true;
            process.force_exit();
            return GLib.SOURCE_REMOVE;
        });
        const closed = this.#cancellable.connect(() => {
            if (timeout)
                GLib.source_remove(timeout);
            timeout = 0;
            process.force_exit();
        });
        try {
            const output = await new Promise((resolve, reject) => {
                process.communicate_utf8_async(null, this.#cancellable, (_, result) => {
                    try {
                        resolve(process.communicate_utf8_finish(result)[1]);
                    } catch (error) {
                        reject(error);
                    }
                });
            });
            if (timedOut)
                throw new Error(`perigauge did not answer in ${COMMAND_TIMEOUT_SECONDS} s`);
            return output;
        } catch (error) {
            if (this.#cancellable.is_cancelled())
                return null;
            throw error;
        } finally {
            // The cancelled handler already cleaned up, and must not be
            // disconnected while it may still be running.
            if (!this.#cancellable.is_cancelled()) {
                this.#cancellable.disconnect(closed);
                if (timeout)
                    GLib.source_remove(timeout);
            }
        }
    }

    close() {
        this.#cancellable.cancel();
    }
}

const severityClass = meter => `perigauge-${meter.absent ? 'unknown' : meter.severity}`;

/**
 * Marks surfaces with dark text, which need darker severity colours. The theme
 * variant is not enough: a theme can pair a dark top bar with light menus.
 */
function followSurface(actor) {
    actor.connect('style-changed', () => {
        const {red, green, blue} = actor.get_theme_node().get_foreground_color();
        if (red * 0.299 + green * 0.587 + blue * 0.114 < 128)
            actor.add_style_class_name('perigauge-on-light');
        else
            actor.remove_style_class_name('perigauge-on-light');
    });
}

/** Ring or bar with the battery level, around or under the device icon. */
const Meter = GObject.registerClass(
class PeriGaugeMeter extends St.Widget {
    constructor(meter, style, size) {
        super({
            layout_manager: new Clutter.BinLayout(),
            y_align: Clutter.ActorAlign.CENTER,
            opacity: meter.absent || meter.stale ? 150 : 255,
        });
        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
        const bars = style === 'bars';
        this.add_child(new St.Icon({
            icon_name: meter.icon,
            icon_size: Math.round(size * (bars ? 0.7 : 0.5)),
            x_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            y_align: bars ? Clutter.ActorAlign.START : Clutter.ActorAlign.CENTER,
            y_expand: true,
        }));
        const area = new St.DrawingArea({
            style_class: severityClass(meter),
            width: size * scaleFactor,
            height: size * scaleFactor,
        });
        area.connect('repaint', () => Meter.#draw(area, meter, bars));
        this.add_child(area);
    }

    static #draw(area, meter, bars) {
        const cr = area.get_context();
        const [width, height] = area.get_surface_size();
        const color = area.get_theme_node().get_foreground_color();
        const fraction = Math.min(1, Math.max(0, (meter.percent ?? 0) / 100));
        const old = meter.stale || meter.absent;
        const line = Math.max(2, height * (bars ? 0.15 : 0.09));
        const paint = (part, alpha, dash) => {
            cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, alpha);
            cr.setDash(dash.map(n => n * line), 0);
            if (bars) {
                cr.moveTo(line / 2, height - line / 2);
                cr.lineTo(line / 2 + (width - line) * part, height - line / 2);
            } else {
                cr.arc(width / 2, height / 2, (height - line) / 2, -Math.PI / 2, (part * 2 - 0.5) * Math.PI);
            }
            cr.stroke();
        };
        cr.setLineWidth(line);
        // Dashes tell old and estimated readings apart without colour.
        paint(1, 0.3, old ? [0.75, 1] : []);
        if (fraction > 0)
            paint(fraction, 1, old || meter.estimated ? [1, 0.75] : []);
        cr.$dispose();
    }
});

function box(vertical, params, children) {
    const actor = new St.BoxLayout(params);
    // GNOME 48 replaced `vertical` with `orientation`.
    if ('orientation' in actor)
        actor.orientation = vertical ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL;
    else
        actor.vertical = vertical;
    children.forEach(child => actor.add_child(child));
    return actor;
}

function label(text, styleClass, {wrap = false, whole = false, ...params} = {}) {
    const actor = new St.Label({text, style_class: styleClass, y_align: Clutter.ActorAlign.CENTER, ...params});
    if (wrap) {
        actor.clutter_text.line_wrap = true;
        actor.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    }
    if (wrap || whole)
        actor.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    return actor;
}

const icon = (name, styleClass) =>
    new St.Icon({icon_name: name, style_class: styleClass, y_align: Clutter.ActorAlign.CENTER});

function stateIcon(device) {
    if (device.absent)
        return 'network-offline-symbolic';
    if (device.severity === 'critical')
        return 'dialog-error-symbolic';
    if (device.severity === 'warn')
        return 'dialog-warning-symbolic';
    if (device.stale)
        return 'document-open-recent-symbolic';
    if (device.charging)
        return 'thunderbolt-symbolic';
    return device.severity === 'unknown' ? 'dialog-question-symbolic' : 'object-select-symbolic';
}

const Indicator = GObject.registerClass(
class PeriGaugeIndicator extends PanelMenu.Button {
    constructor(extension) {
        super(0.5, 'PeriGauge');
        this._settings = extension.getSettings();
        this._brandIcon = Gio.icon_new_for_string(`${extension.path}/icons/perigauge-symbolic.svg`);
        this._reader = new Reader();
        this._snapshot = null;
        this._error = '';
        this._reading = false;
        this._timer = 0;

        this._panel = new St.BoxLayout({style_class: 'panel-status-indicators-box perigauge-panel'});
        followSurface(this._panel);
        this.add_child(this._panel);
        this._buildMenu(extension);

        this._settings.connectObject('changed', (_, key) => {
            if (key === 'update-interval')
                this._schedule();
            else
                this._render();
        }, this);
        this.menu.connectObject('open-state-changed', (_, open) => {
            if (open)
                this._render();
        }, this);

        this._render();
        this._schedule();
        this._update(false);
    }

    _buildMenu(extension) {
        this.menu.box.add_style_class_name('perigauge-popup');
        followSurface(this.menu.box);
        const header = new PopupMenu.PopupBaseMenuItem({activate: false, hover: false, can_focus: false});
        this._readAt = label('', 'perigauge-secondary');
        header.add_child(box(true, {x_expand: true}, [label('PeriGauge', 'perigauge-title'), this._readAt]));
        const button = (iconName, name, action) => {
            const actor = new St.Button({
                style_class: 'button perigauge-button', can_focus: true, accessible_name: name,
                y_align: Clutter.ActorAlign.CENTER, child: new St.Icon({icon_name: iconName, icon_size: 16}),
            });
            actor.connect('clicked', action);
            header.add_child(actor);
            return actor;
        };
        this._refreshButton = button('view-refresh-symbolic', 'Refresh battery readings', () => this._update(true));
        button('preferences-system-symbolic', 'PeriGauge settings', () => {
            this.menu.close();
            extension.openPreferences();
        });
        this.menu.addMenuItem(header);

        // Many devices scroll instead of growing past the screen.
        this._list = new PopupMenu.PopupMenuSection();
        const scroll = new St.ScrollView({
            style_class: 'perigauge-scroll', overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC,
        });
        scroll.set_child(this._list.actor);
        const section = new PopupMenu.PopupMenuSection();
        section.actor.add_child(scroll);
        this.menu.addMenuItem(section);
        section.actor._delegate = section;
        this._list._setParent?.(section);
    }

    _schedule() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, this._settings.get_uint('update-interval'), () => {
            this._update(false);
            return GLib.SOURCE_CONTINUE;
        });
    }

    async _update(refresh) {
        if (this._reading)
            return;
        this._reading = true;
        this._refreshButton.reactive = false;
        if (refresh)
            this._readAt.text = 'Reading…';
        try {
            const output = await this._reader.read(refresh);
            if (output === null)
                return;
            this._snapshot = Model.parse(output);
            this._error = '';
        } catch (error) {
            this._error = error.message;
        }
        this._reading = false;
        this._refreshButton.reactive = true;
        this._render();
    }

    _render() {
        const now = Date.now() / 1000;
        const devices = (this._snapshot?.devices ?? []).map(d => Model.describe(d, now));
        const shown = this._settings.get_boolean('show-out-of-range')
            ? [...devices.filter(d => !d.absent), ...devices.filter(d => d.absent)]
            : devices.filter(d => !d.absent);
        const style = this._settings.get_string('display-style');
        this._renderPanel(shown, style);
        // The popup is only built while someone looks at it.
        if (this.menu.isOpen)
            this._renderList(shown, style, now);
    }

    _renderPanel(devices, style) {
        this._panel.destroy_all_children();
        const {meters, more} = Model.panelMeters(devices, this._settings.get_string('panel-mode'));
        for (const meter of meters) {
            const text = label(meter.text, `perigauge-panel-text perigauge-text-${meter.severity}`, {whole: true});
            if (meter.stale || meter.absent)
                text.opacity = 150;
            const actors = [new Meter(meter, style, 20), text];
            if (meter.charging && !meter.stale && !meter.absent)
                actors.push(icon('thunderbolt-symbolic', 'perigauge-small-icon'));
            this._panel.add_child(box(false, {style_class: 'perigauge-panel-meter'}, actors));
        }
        if (more > 0)
            this._panel.add_child(label(`+${more}`, 'perigauge-panel-text', {whole: true}));
        if (meters.length === 0) {
            this._panel.add_child(new St.Icon({gicon: this._brandIcon, style_class: 'system-status-icon'}));
            const worst = this._error ? 'warn' : Model.worstSeverity(devices);
            if (worst !== 'ok') {
                this._panel.add_child(icon(worst === 'critical' ? 'dialog-error-symbolic' : 'dialog-warning-symbolic',
                    `perigauge-small-icon perigauge-${worst}`));
            }
        }
        this.accessible_name = ['PeriGauge', this._error, ...devices.map(d => d.spoken)].filter(Boolean).join('. ');
    }

    _renderList(devices, style, now) {
        // Rebuilding must not throw away the keyboard position.
        const focus = global.stage.key_focus;
        const focused = focus ? this._list._getMenuItems().findIndex(item => item.contains(focus)) : -1;
        this._list.removeAll();
        if (!this._reading) {
            this._readAt.text = this._snapshot
                ? `Last read ${Model.relativeTime(this._snapshot.generatedAt, now)}` : 'Not read yet';
        }
        if (this._error)
            this._list.addMenuItem(this._banner(this._error));
        for (const issue of this._snapshot?.issues ?? []) {
            this._list.addMenuItem(this._banner(String(issue.detail || issue.code || ''),
                issue.code === 'hidraw-permission-denied' ? Model.UDEV_COMMAND : ''));
        }
        for (const device of devices)
            this._list.addMenuItem(this._card(device, style));
        if (this._snapshot && !this._error && devices.length === 0) {
            this._list.addMenuItem(this._message([
                label('No battery-powered peripherals found', 'perigauge-name', {wrap: true}),
                label('Run “perigauge doctor” in a terminal to see what was detected.', 'perigauge-secondary', {wrap: true}),
            ]));
        }
        if (focused >= 0)
            this._list._getMenuItems()[focused]?.grab_key_focus();
    }

    _card(device, style) {
        const item = new PopupMenu.PopupBaseMenuItem({activate: false, style_class: 'perigauge-card'});
        const rows = [
            box(false, {style_class: 'perigauge-heading'}, [
                label(device.name, 'perigauge-name', {x_expand: true}),
                label(device.text, `perigauge-value ${severityClass(device)}`, {whole: true}),
            ]),
            box(false, {style_class: 'perigauge-state'}, [
                icon(stateIcon(device), 'perigauge-small-icon'), label(device.state, ''),
            ]),
            label(device.detail, 'perigauge-secondary'),
        ];
        if (device.error)
            rows.push(label(device.error, 'perigauge-secondary', {wrap: true}));
        if (device.parts.length > 0) {
            rows.push(box(false, {style_class: 'perigauge-parts'}, device.parts.map(part =>
                box(false, {style_class: 'perigauge-panel-meter'}, [
                    new Meter(part, style, 22), label(`${part.label} ${part.text}`, '', {whole: true}),
                    ...part.charging && !part.stale && !part.absent ? [icon('thunderbolt-symbolic', 'perigauge-small-icon')] : [],
                ]))));
        }
        item.add_child(new Meter(device, style, 48));
        item.add_child(box(true, {x_expand: true, y_align: Clutter.ActorAlign.CENTER}, rows));
        item.accessible_name = device.spoken;
        return item;
    }

    _message(rows) {
        const item = new PopupMenu.PopupBaseMenuItem({activate: false, hover: false});
        item.add_child(box(true, {x_expand: true, style_class: 'perigauge-message'}, rows));
        item.accessible_name = rows.map(row => row.text).filter(Boolean).join('. ');
        return item;
    }

    _banner(text, command = '') {
        const rows = [label(text, '', {wrap: true})];
        if (command) {
            const copy = new St.Button({
                style_class: 'button perigauge-button', can_focus: true, label: 'Copy command',
                x_align: Clutter.ActorAlign.START,
            });
            copy.connect('clicked', () => {
                St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, command);
                copy.label = 'Copied';
            });
            rows.push(label(command, 'perigauge-command', {wrap: true}), copy);
        }
        const item = this._message(rows);
        item.insert_child_at_index(icon('dialog-warning-symbolic', 'popup-menu-icon perigauge-warn'), 0);
        return item;
    }

    destroy() {
        this._reader.close();
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        this._settings.disconnectObject(this);
        super.destroy();
    }
});

export default class PeriGaugeExtension extends Extension {
    enable() {
        this._indicator = new Indicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
