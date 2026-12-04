// Match the polling validator in Quartz 2.3.2 without expanding the schedule.
// In particular, Quartz permits rollover ranges and parses named months and
// weekdays by their three-letter prefixes.
const DAY_OF_MONTH = 3;
const MONTH = 4;
const DAY_OF_WEEK = 5;
const YEAR = 6;
const MAX_INT = 2_147_483_647;
const FIELD_BOUNDS = [[0, 59], [0, 59], [0, 23], [1, 31], [1, 12], [1, 7], [0, MAX_INT]];
const MONTHS = new Set('JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' '));
const WEEKDAYS = new Set('SUN MON TUE WED THU FRI SAT'.split(' '));

function integer(value: string): number {
    const number = Number(value);
    return /^[+-]?\d+$/.test(value) && number >= -MAX_INT - 1 && number <= MAX_INT ? number : NaN;
}

const digits = (value: string) => /^\d+/.exec(value)?.[0] ?? '';
const dayField = (field: number) => field === DAY_OF_MONTH || field === DAY_OF_WEEK;
const nthWeekday = (value: string) => {
    const count = integer(value);
    return count >= 1 && count <= 5;
};

function validTerm(term: string, field: number): boolean | 'unspecified' {
    const [min, max] = FIELD_BOUNDS[field];
    const first = term[0];
    if (first === '?') return dayField(field) && term.length < 3 ? 'unspecified' : false;
    if (first === '*' || first === '/') {
        const start = first === '*' ? 1 : 0;
        return term[start] !== '/' || integer(term.slice(start + 1)) <= max;
    }
    const last = /^L(?:-(\d+)W?|W)?$/.exec(term);
    if (last) return field !== DAY_OF_MONTH || !last[1] || integer(last[1]) <= 30;

    if (first >= 'A' && first <= 'Z') {
        const names = field === MONTH ? MONTHS : field === DAY_OF_WEEK ? WEEKDAYS : null;
        if (!names?.has(term.slice(0, 3))) return false;
        if (term[3] === '-') return names.has(term.slice(4, 7));
        return field !== DAY_OF_WEEK || term[3] !== '#' || nthWeekday(term.slice(4));
    }

    const value = digits(term);
    const start = integer(value);
    if (Number.isNaN(start)) return false;
    const tail = term.slice(value.length);
    if (tail[0] === 'L') return field === DAY_OF_WEEK && start >= 1 && start <= 7;
    if (tail[0] === 'W') return field === DAY_OF_MONTH && start <= 31;
    if (tail[0] === '#') return field === DAY_OF_WEEK && nthWeekday(tail.slice(1));

    // Quartz reserves its internal wildcard and unspecified values when it
    // checks bounds, and does not cap an increment on an explicit range.
    const wildcard = start === 99;
    const unspecified = dayField(field) && start === 98;
    if (!wildcard && !unspecified && (start < min || start > max)) return false;
    if (tail[0] === '-') {
        const end = digits(tail.slice(1));
        const stop = integer(end);
        if (Number.isNaN(stop) || (!wildcard && !unspecified && stop > max)) return false;
        const modifier = tail.slice(end.length + 1);
        const step = modifier[0] === '/' ? integer(digits(modifier.slice(1))) : 1;
        return !Number.isNaN(step) && (field !== YEAR || (!wildcard && step === 0) || stop >= (wildcard ? 1970 : start));
    }
    if (tail[0] === '/') {
        const step = digits(tail.slice(1));
        if (!(integer(step) <= max) || (step.length === 1 && tail.length > 2)) return false;
        if (field === YEAR && start !== 99 && Number(step) > 0 && start > new Date().getFullYear() + 100) return false;
        return unspecified && Number(step) === 0 ? 'unspecified' : true;
    }
    return unspecified ? 'unspecified' : true;
}

export function isValidQuartzCron(expression: unknown): boolean {
    if (typeof expression !== 'string') return false;
    const fields = expression.toUpperCase().split(/[ \t]+/).filter(Boolean).slice(0, YEAR + 1)
        .map(field => field.replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, ''));
    if (fields.length < YEAR) return false;
    const unspecified = new Set<number>();
    for (const [field, value] of fields.entries()) {
        if (dayField(field) && value.includes('L') && value.includes(',')) return false;
        if (field === DAY_OF_WEEK && value.indexOf('#') !== value.lastIndexOf('#')) return false;
        const terms = value.split(',').filter(Boolean);
        if (!terms.length) return false;
        for (const term of terms) {
            const result = validTerm(term, field);
            if (result === false) return false;
            if (result === 'unspecified') unspecified.add(field);
        }
    }
    return unspecified.has(DAY_OF_MONTH) !== unspecified.has(DAY_OF_WEEK);
}
