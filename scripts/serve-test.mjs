import { preview } from 'vite';
// Tests use explicit process settings and never load local .env files.
await preview({ envFile:false, preview:{host:'127.0.0.1',port:4173,strictPort:true} });
