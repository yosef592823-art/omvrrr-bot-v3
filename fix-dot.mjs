import fs from 'fs';
const p='Famiglia/Corleone/messageHandler.js';
let c=fs.readFileSync(p,'utf8');
c=c.replace(/const rawCmdName = isCmd \? afterPrefix\.split\([^)]+\)\[0\]\.toLowerCase\(\) : "";/, 'const rawCmdName = isCmd ? afterPrefix.split(/[ \t]+/)[0].toLowerCase() : "";\n    if (isCmd && !rawCmdName) return;');
c=c.replace(/if \(!plugin\) \{[\s\S]*?return await sock\.sendMessage\([\s\S]*?\);\s*\}/, 'if (!plugin) {\n      log.message({ ...boxInfo, isCmd: true });\n      return;\n    }');
fs.writeFileSync(p,c,'utf8');
