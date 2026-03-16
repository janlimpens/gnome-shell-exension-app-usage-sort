import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const DATA_FILE = GLib.build_filenamev([GLib.get_user_data_dir(), 'app-usage-sort', 'usage.json']);
const RECENCY_WEIGHT = 0.6;
const FREQ_WEIGHT = 0.4;
const MAX_FREQ = 50;
const MAX_HISTORY = 500;
const DECAY_MS = 30 * 86400 * 1000;
const MAX_RETRIES = 10;

const ensureDataDir = () => {
    try {
        Gio.File.new_for_path(DATA_FILE).get_parent().make_directory_with_parents(null);
    } catch {}
};

const loadUsageData = () => {
    try {
        const [, contents] = Gio.File.new_for_path(DATA_FILE).load_contents(null);
        return JSON.parse(new TextDecoder().decode(contents));
    } catch {
        return {};
    }
};

const saveUsageData = data => {
    try {
        Gio.File.new_for_path(DATA_FILE).replace_contents(
            new TextEncoder().encode(JSON.stringify(data)),
            null, false,
            Gio.FileCreateFlags.REPLACE_DESTINATION,
            null
        );
    } catch (e) {
        console.error(`app-usage-sort: save failed: ${e}`);
    }
};

const recordLaunch = (appId, data, now = Date.now()) => {
    if (!data[appId])
        data[appId] = {launches: []};
    data[appId].launches.push(now);
    data[appId].launches = data[appId].launches
        .filter(t => t > now - DECAY_MS)
        .slice(-MAX_HISTORY);
};

const computeScore = (entry, now = Date.now()) => {
    if (!entry)
        return 0;
    const recent = entry.launches.filter(t => t > now - DECAY_MS);
    const last = recent.length ? Math.max(...recent) : 0;
    const recency = last ? 1 - (now - last) / DECAY_MS : 0;
    const freq = Math.min(recent.length, MAX_FREQ) / MAX_FREQ;
    return RECENCY_WEIGHT * recency + FREQ_WEIGHT * freq;
};

export default class AppUsageSort extends Extension {
    enable() {
        ensureDataDir();
        this._usageData = loadUsageData();
        this._patched = null;
        this._retryId = null;
        this._retryCount = 0;
        this._tryPatch();
    }

    disable() {
        this._unpatch();
        this._usageData = null;
    }

    _tryPatch() {
        const providers =
            Main.overview?._overview?.controls?._searchController?._searchResults?._providers;
        if (!providers?.length) {
            if (this._retryCount >= MAX_RETRIES) {
                console.error('app-usage-sort: gave up waiting for providers');
                return;
            }
            this._retryCount += 1;
            this._retryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                this._retryId = null;
                this._tryPatch();
                return GLib.SOURCE_REMOVE;
            });
            return;
        }
        const appProvider = providers.find(p => p.constructor?.name === 'AppSearchProvider');
        if (!appProvider) {
            console.error('app-usage-sort: AppSearchProvider not found');
            return;
        }
        this._patch(appProvider.constructor);
    }

    _patch(cls) {
        this._patched = cls;
        const ext = this;

        this._origGetInitial = cls.prototype.getInitialResultSet;
        this._origGetSubsearch = cls.prototype.getSubsearchResultSet;
        this._origActivate = cls.prototype.activateResult;

        cls.prototype.getInitialResultSet = async function(terms, cancellable) {
            const results = await ext._origGetInitial.call(this, terms, cancellable);
            return ext._sort(results);
        };

        cls.prototype.getSubsearchResultSet = async function(prev, terms, cancellable) {
            const results = await ext._origGetSubsearch.call(this, prev, terms, cancellable);
            return ext._sort(results);
        };

        cls.prototype.activateResult = function(appId, terms) {
            recordLaunch(appId, ext._usageData);
            saveUsageData(ext._usageData);
            ext._origActivate.call(this, appId, terms);
        };
    }

    _unpatch() {
        if (this._retryId) {
            GLib.source_remove(this._retryId);
            this._retryId = null;
        }
        if (!this._patched)
            return;
        const cls = this._patched;
        cls.prototype.getInitialResultSet = this._origGetInitial;
        cls.prototype.getSubsearchResultSet = this._origGetSubsearch;
        cls.prototype.activateResult = this._origActivate;
        this._patched = null;
    }

    _sort(results) {
        return [...results].sort((a, b) =>
            computeScore(this._usageData[b]) - computeScore(this._usageData[a])
        );
    }
}
