import assert from 'node:assert/strict';
import { isValidQuartzCron } from './quartz-cron.js';

// These cases were checked against CronExpression.isValidExpression in the
// stock engine's Quartz 2.3.2 dependency.
const valid = [
    '0 */5 * ? * *',
    '0 0 0 1 * ?',
    '59 59 23 ? 12 7',
    '0 0 12 ? jan-mar mon-fri 2027',
    '0 0 12 ? NOV-FEB FRI-MON 2027-2029',
    '0 0 22-2 ? 2,5,8 2-6/2',
    '0 5/15 12 ? * MON,WED,FRI',
    '0 0 12 L * ?',
    '0 0 12 L-3 * ?',
    '0 0 12 L-2W * ?',
    '0 0 12 LW * ?',
    '0 0 12 15W * ?',
    '0 0 12 ? * 6L',
    '0 0 12 ? * FRIL',
    '0 0 12 ? * 6#3',
    '0 0 12 ? * WED#5',
    ' 0\t0 12 ? January Monday 1970 ',
    '0 0 12 ? * MON 2199',
    '0 0 12 ? * MON 2027/2',
    '0 0 12 ? * MON-FRI/2 2027',
    '0 0 12 ? * MON 2027 ignored-after-year'
];
const invalid = [
    '',
    '  \t ',
    '* * * * *',
    '60 0 12 ? * MON',
    '0 60 12 ? * MON',
    '0 0 25 ? * MON',
    '0 0 12 0 * ?',
    '0 0 12 32 * ?',
    '0 0 12 ? 0 MON',
    '0 0 12 ? 13 MON',
    '0 0 12 ? * 0',
    '0 0 12 ? * 8',
    '0 0 12 ? * ?',
    '0 0 12 15 * MON',
    '0 0 12 * * *',
    '0 0 12 ? FOO MON',
    '0 0 12 ? * FUNDAY',
    '0 0 12 ? * MON-FOO',
    '0 0 12 ? * MON#0',
    '0 0 12 ? * MON#6',
    '0 0 12 ? * MON#2,FRI#3',
    '0 0 12 ? * MONL,FRI',
    '0 0 12 L-31 * ?',
    '0 0 12 32W * ?',
    '0 0 12 L,1 * ?',
    '0 0 12 ? * MON 2029-2027',
    '0 0 */24 ? * MON'
];

for (const expression of valid) assert.equal(isValidQuartzCron(expression), true, expression);
for (const expression of invalid) assert.equal(isValidQuartzCron(expression), false, expression);
assert.equal(isValidQuartzCron(undefined), false);
console.log('Quartz 2.3.2 polling cron: ranges, steps, special days, optional years and invalid fields passed');
