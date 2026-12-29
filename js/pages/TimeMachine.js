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

// Rebuilds the list as it was at the end of the day `target` ("YYYY-MM-DD").
export function listAt(present, target) {
    const placed = []; // position known from history
    const unknown = []; // no usable history, so position is estimated

    present.forEach(([level, err], index) => {
        if (!level) return;

        // Newest first. Same-day entries keep the order they have in the JSON.
        const history = (level.positionHistory || [])
            .map((entry) => ({ entry, day: toDay(entry.date) }))
            .filter((h) => h.day)
            .sort((a, b) => b.day.localeCompare(a.day));

        const past = history.filter((h) => h.day <= target);
        const item = {
            level: {
                ...level,
                currentRank: index + 1,
                positionHistory: past.map((h) => h.entry),
            },
            err,
        };

        if (past.length) {
            item.position = Number(past[0].entry.position);
            placed.push(item);
        } else if (history.length) {
            // Every entry is newer than the target date.
            const oldest = history[history.length - 1].entry;
            const change = Number(oldest.change) || 0;
            // No change on the oldest entry = that's when it was first added.
            if (change === 0) return;
            item.position = Number(oldest.position) + change;
            placed.push(item);
        } else {
            item.level.estimated = true;
            unknown.push(item);
        }
    });

    placed.sort((a, b) => a.position - b.position);

    // Put known levels in their slots and fill the gaps with the unknown ones.
    const result = [];
    while (placed.length || unknown.length) {
        const usePlaced =
            placed.length && (!unknown.length || placed[0].position <= result.length + 1);
        const item = usePlaced ? placed.shift() : unknown.shift();
        result.push([item.level, item.err]);
    }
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
        };
    },
    computed: {
        earliest() {
            const days = (this.present || [])
                .flatMap(([level]) => level?.positionHistory || [])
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
        travel() {
            if (this.picked < this.earliest) {
                this.message = "The history does not go back that far.";
                return;
            }
            const day = this.picked > this.today ? this.today : this.picked;
            const past = listAt(this.present, day);
            this.message = "";
            this.viewing = day;
            this.estimated = past.filter(([level]) => level.estimated).length;
            this.open = false;
            this.$emit("travel", past);
        },
        goToPresent() {
            this.viewing = null;
            this.$emit("travel", this.present);
        },
    },
};