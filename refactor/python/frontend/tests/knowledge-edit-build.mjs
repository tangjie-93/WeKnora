// Isolated build: never import the repository Vite config or any dotenv file.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwind from '@tailwindcss/vite';
const owned = await mkdtemp(join(tmpdir(), 'weknora-edit-build-'));
try {
    await build({ root:resolve(fileURLToPath(new URL('..',import.meta.url))),configFile:false,envFile:false,
        envDir:owned,plugins:[vue(),tailwind()],css:{preprocessorMaxWorkers:0},build:{outDir:join(owned,'dist')} });
} finally { await rm(owned,{recursive:true,force:true}); }
