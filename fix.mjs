import fs from 'fs'; 
const p = 'Famiglia/Corleone/messageHandler.js'; 
let c = fs.readFileSync(p, 'utf8'); 
const i = c.indexOf('    if (!isCmd) {'); 
if (i !== -1) c = c.slice(0, i); 
