import process from 'node:process';
if (process.argv[2] === 'monitor') await import('./monitor.mjs');
else await import('./backup.mjs');
