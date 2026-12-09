const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const directory = path.join(__dirname, '../site/data');
const { DATA } = vm.runInNewContext(fs.readFileSync(path.join(directory, 'data.js'), 'utf8') + 'window', { window: {} });
const index = { people: DATA.people, bookCount: DATA.books.length, recCount: DATA.recCount };
fs.writeFileSync(path.join(directory, 'people.js'), 'window.PEOPLE_INDEX=' + JSON.stringify(index) + ';\n');
