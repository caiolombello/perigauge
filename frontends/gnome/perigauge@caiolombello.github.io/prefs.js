import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

function choice(settings, key, title, options) {
    const row = new Adw.ComboRow({
        title,
        model: Gtk.StringList.new(options.map(([, text]) => text)),
        selected: Math.max(0, options.findIndex(([value]) => value === settings.get_string(key))),
    });
    row.connect('notify::selected', () => settings.set_string(key, options[row.selected][0]));
    return row;
}

export default class PeriGaugePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;

        const display = new Adw.PreferencesGroup({title: 'Display'});
        display.add(choice(settings, 'panel-mode', 'Top bar', [
            ['all', 'All devices'], ['lowest', 'Lowest only'], ['icon', 'Icon only'],
        ]));
        display.add(choice(settings, 'display-style', 'Battery style', [
            ['rings', 'Circles (gauge)'], ['bars', 'Bars'],
        ]));
        const absent = new Adw.SwitchRow({title: 'Show devices that are out of range'});
        settings.bind('show-out-of-range', absent, 'active', Gio.SettingsBindFlags.DEFAULT);
        display.add(absent);

        const reading = new Adw.PreferencesGroup({
            title: 'Reading',
            description: 'Notifications, low-battery thresholds and device names are set in ~/.config/perigauge/config.toml.',
        });
        const interval = Adw.SpinRow.new_with_range(5, 3600, 5);
        interval.title = 'Refresh every (seconds)';
        settings.bind('update-interval', interval, 'value', Gio.SettingsBindFlags.DEFAULT);
        reading.add(interval);

        const page = new Adw.PreferencesPage();
        page.add(display);
        page.add(reading);
        window.add(page);
    }
}
