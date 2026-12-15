'use strict';
/* Set or reset one staff password from the terminal.
   Usage: npm run passwd -- <username>            (asks for the password)
          npm run passwd -- <username> <password> (not recommended: shell history) */
const readline = require('node:readline');
const { db } = require('./db');
const { hashPassword, passwordProblem } = require('./auth');

const username = process.argv[2];
const inline = process.argv[3];

if (!username){
  console.error('Usage: npm run passwd -- <username>');
  process.exit(1);
}

const account = db.prepare('SELECT id, username FROM staff WHERE username = ?').get(username);
if (!account){
  console.error('No account with username: ' + username);
  process.exit(1);
}

function save(password){
  const problem = passwordProblem(password);
  if (problem){
    console.error('Weak password: ' + problem);
    process.exit(1);
  }
  const now = new Date().toISOString();
  db.prepare('UPDATE staff SET password_hash = ?, active = 1 WHERE id = ?').run(hashPassword(password), account.id);
  db.prepare('DELETE FROM sessions WHERE staff_id = ?').run(account.id);
  db.prepare('INSERT INTO audit (staff_id, username, action, entity, entity_id, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(account.id, account.username, 'password_reset', 'staff', account.id, 'set from terminal', now);
  console.log('Password updated for ' + account.username + '. All sessions for this account are signed out.');
  process.exit(0);
}

if (inline){
  save(inline);
} else {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question('New password for ' + username + ': ', answer => {
    rl.close();
    save(answer.trim());
  });
}
