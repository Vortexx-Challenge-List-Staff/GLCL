import { store } from "../../main.js";

// Only matters for dates like 03/04/2026. true = 3 April, false = March 4.
const DAY_FIRST = true;

// Turns a history date into "YYYY-MM-DD" (sortable, no timezone trouble).
export function toDay(value) {
    const text = String(value ?? "").trim();
    let y, m, d, match;

    if ((match = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) {
        [, y, m, d] = match.map(Number);
    } else if ((match = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/))) {
        let a, b;
        [, a, b, y] = match.map(Number);
        const dayFirst = a > 12 ? true : b > 12 ? false : DAY_FIRST;
        [d, m] = dayFirst ? [a, b] : [b, a];
        if (y < 100) y += 2000;
    } else {
        // Written dates such as "October 29th, 2024" or "29 Oct 2024"
        const parsed = new Date(text.replace(/(\d)(st|nd|rd|th)\b/gi, "$1"));
        if (!/\d{4}/.test(text) || isNaN(parsed)) return null;
        [y, m, d] = [parsed.getFullYear(), parsed.getMonth() + 1, parsed.getDate()];
    }

    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    return [y, String(m).padStart(2, "0"), String(d).padStart(2, "0")].join("-");
}

// Loads the levels named in data/_removed.json (they are no longer in _list.json).
export async function loadRemoved() {
    const levels = [];
    const problems = [];
    let entries;

    try {
        const response = await fetch("/data/_removed.json");
        if (!response.ok) throw new Error();
        entries = await response.json();
        if (!Array.isArray(entries)) throw new Error();
    } catch {
        problems.push("data/_removed.json is missing or has a typo.");
        return { levels, problems };
    }

    await Promise.all(
        entries.map(async ({ file, removed, position }) => {
            const removedDay = toDay(removed);
            try {
                if (!removedDay) throw new Error();
                const response = await fetch(`/data/levels/${encodeURIComponent(file)}.json`);
                if (!response.ok) throw new Error();
                const level = await response.json();
                level.path = file;
                level.records = (level.records || []).sort((a, b) => b.percent - a.percent);
                levels.push({ level, removedDay, position });
            } catch {
                problems.push(`Could not load removed level "${file}".`);
            }
        }),
    );

    return { levels, problems };
}

const clean = (name) => String(name ?? "").trim().toLowerCase();

// Finds the levels that moved up when `name` was removed (highest first).
// The first one that exists on the chosen date was right below it.
function levelsBelow(present, name) {
    const moves = present.flatMap(([level]) =>
        (level?.positionHistory || [])
            .filter((e) => clean(e.causeName) === clean(name) && Number(e.change) > 0)
            .map((e) => ({ name: level.name, position: Number(e.position), day: toDay(e.date) }))
            .filter((move) => move.day),
    );
    // Its last such date is the removal.
    const last = moves.map((move) => move.day).sort().pop();
    return moves
        .filter((move) => move.day === last)
        .sort((a, b) => a.position - b.position)
        .map((move) => move.name);
}

// Rebuilds the list as it was at the end of the day `target` ("YYYY-MM-DD").
// Removed levels that can't be shown are reported in `hidden`.
export function listAt(present, target, removed = [], hidden = []) {
    const placed = []; // position known
    const unknown = []; // no usable history, so position is estimated
    const loose = []; // removed levels without a position of their own

    // Returns the first history date if the level wasn't added yet on `target`.
    function add(level, err, extra, fallback, removedDay) {
        // Newest first. Same-day entries keep the order they have in the JSON.
        const all = (level.positionHistory || [])
            .map((entry) => ({ entry, day: toDay(entry.date) }))
            .filter((h) => h.day)
            .sort((a, b) => b.day.localeCompare(a.day));
        // For a removed level, skip the entry about the removal itself.
        const history = removedDay ? all.filter((h) => h.day < removedDay) : all;

        const past = history.filter((h) => h.day <= target);
        const item = {
            level: { ...level, ...extra, positionHistory: past.map((h) => h.entry) },
            err,
        };

        if (past.length) {
            item.position = Number(past[0].entry.position);
        } else if (history.length) {
            // Every entry is newer than the target date.
            const { entry: oldest, day } = history[history.length - 1];
            const change = Number(oldest.change) || 0;
            // No change on the oldest entry = that's when it was first added.
            if (change === 0) return day;
            item.position = Number(oldest.position) + change;
        } else {
            item.level.estimated = true;
            const position = fallback || all[all.length - 1]?.entry.position;
            if (!position) {
                (removedDay ? loose : unknown).push(item);
                return;
            }
            item.position = Number(position);
        }
        placed.push(item);
    }

    present.forEach(([level, err], index) => {
        if (level) add(level, err, { currentRank: index + 1 });
    });

    const listed = new Set(present.map(([level]) => level?.name));
    removed.forEach(({ level, removedDay, position }) => {
        // Only show it on dates before it was removed.
        if (target >= removedDay) return;
        if (listed.has(level.name)) {
            hidden.push(`${level.name} is still in _list.json.`);
            return;
        }
        const starts = add(level, null, { removed: true }, position, removedDay);
        if (starts) {
            hidden.push(`${level.name} is hidden: its position history only starts on ${starts}.`);
        }
    });

    placed.sort(
        (a, b) => a.position - b.position || !!b.level.removed - !!a.level.removed,
    );

    // Put known levels in their slots and fill the gaps with the unknown ones.
    const result = [];
    while (placed.length || unknown.length) {
        const usePlaced =
            placed.length && (!unknown.length || placed[0].position <= result.length + 1);
        const item = usePlaced ? placed.shift() : unknown.shift();
        result.push([item.level, item.err]);
    }

    // Put removed levels back right above the level that was below them.
    loose.forEach(({ level }) => {
        let index = -1;
        for (const name of levelsBelow(present, level.name)) {
            index = result.findIndex(([other]) => other.name === name);
            if (index !== -1) break;
        }
        if (index === -1) {
            hidden.push(`${level.name} is at the bottom: add its "position" in _removed.json.`);
            result.push([level, null]);
        } else {
            level.estimated = false;
            result.splice(index, 0, [level, null]);
        }
    });
    return result;
}

export default {
    props: { list: Array },
    emits: ["travel"],
    template: `
        <div style="padding: 5px 10px; margin-bottom: 10px;">
            <div v-if="viewing" style="background: #0881c6; color: white; border-radius: 6px; padding: 12px; text-align: center;">
                <p>You are looking at the list as it was on <strong>{{ pretty(viewing) }}</strong></p>
                <p v-if="estimated" style="font-size: 0.85em; margin-top: 4px;">
                    {{ estimated }} level(s) have no history, so their position is a guess.
                </p>
                <p style="font-size: 0.85em; margin-top: 4px;">
                    Removed levels loaded: {{ removed.length }}
                </p>
                <button type="button" @click="goToPresent" style="margin-top: 8px; padding: 6px 14px; border: none; border-radius: 4px; background: #242c3c; color: white; cursor: pointer; font-weight: bold;">
                    Go to present
                </button>
            </div>

            <button type="button" @click="open = !open" style="margin-top: 8px; background: none; border: none; color: inherit; cursor: pointer; font-weight: bold;">
                🕰 Time Machine {{ open ? '▲' : '▼' }}
            </button>

            <form v-if="open" @submit.prevent="travel" style="margin-top: 8px; padding: 12px; border: 1px solid rgba(128,128,128,0.4); border-radius: 6px; text-align: center;">
                <p v-if="!earliest">No readable dates were found in the position history.</p>
                <template v-else>
                    <p style="margin-bottom: 10px;">Pick a date to see where the levels were placed. History starts on {{ pretty(earliest) }}.</p>
                    <label>
                        <strong>Destination: </strong>
                        <input type="date" v-model="picked" :min="earliest" :max="today" required
                            :style="{ colorScheme: store.dark ? 'dark' : 'light' }"
                            style="background: transparent; color: inherit; border: 1px solid rgba(128,128,128,0.6); border-radius: 4px; padding: 6px;">
                    </label>
                    <button type="submit" style="margin-left: 8px; padding: 7px 16px; border: none; border-radius: 4px; background: #0881c6; color: white; cursor: pointer;">
                        Go!
                    </button>
                    <p v-if="message" style="margin-top: 8px; color: #e55;">{{ message }}</p>
                </template>
            </form>

            <template v-if="open || viewing">
                <p v-for="note in problems.concat(hidden)" style="margin-top: 8px; color: #e55; text-align: center;">{{ note }}</p>
            </template>
        </div>
    `,
    data() {
        return {
            store,
            present: this.list, // untouched copy of today's list
            open: false,
            picked: "",
            viewing: null,
            estimated: 0,
            message: "",
            removed: [],
            problems: [],
            hidden: [],
        };
    },
    created() {
        this.loading = loadRemoved().then(({ levels, problems }) => {
            this.removed = levels;
            this.problems = problems;
        });
    },
    computed: {
        earliest() {
            const days = (this.present || [])
                .map(([level]) => level)
                .concat(this.removed.map((r) => r.level))
                .flatMap((level) => level?.positionHistory || [])
                .map((entry) => toDay(entry.date))
                .filter(Boolean)
                .sort();
            return days[0] || null;
        },
        today() {
            const now = new Date();
            return toDay(`${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`);
        },
    },
    methods: {
        pretty(day) {
            return new Date(day + "T12:00:00").toLocaleDateString("en-GB", {
                weekday: "long",
                day: "numeric",
                month: "long",
                year: "numeric",
            });
        },
        async travel() {
            await this.loading;
            if (this.picked < this.earliest) {
                this.message = "The history does not go back that far.";
                return;
            }
            const day = this.picked > this.today ? this.today : this.picked;
            const hidden = [];
            const past = listAt(this.present, day, this.removed, hidden);
            this.hidden = hidden;
            this.message = "";
            this.viewing = day;
            this.estimated = past.filter(([level]) => level.estimated).length;
            this.open = false;
            this.$emit("travel", past);
        },
        goToPresent() {
            this.viewing = null;
            this.hidden = [];
            this.$emit("travel", this.present);
        },
    },
};