// Child process used by numbering.test.ts: opens its own connection to the
// shared database file and inserts confessions as fast as it can.
import { createConfession } from '../../src/db/confessions.js';
import { openDatabase } from '../../src/db/index.js';

const [path, guildId, countArg] = process.argv.slice(2);
const db = openDatabase(path!);
const numbers: number[] = [];
for (let i = 0; i < Number(countArg); i++) {
  numbers.push(createConfession(db, { guildId: guildId!, status: 'posted', content: 'x', hasImage: false, encryptAuthor: null }).number);
}
db.close();
process.send!(numbers);
