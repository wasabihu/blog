#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const getArg = (flag, fallback = '') => {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
};

const lang = getArg('--lang', 'zh');
const slug = getArg('--slug');
const title = getArg('--title', slug || 'Untitled Post');
const project = getArg('--project', '');

if (!slug || !['zh', 'en'].includes(lang)) {
  console.error('Usage: npm run new -- --lang zh|en --slug my-post-slug --title "Post Title" [--project sessfork]');
  process.exit(1);
}

const today = new Date().toISOString().slice(0, 10);
const filename = `${slug}-${lang}.md`;
const dest = path.resolve('src/content/posts', filename);

if (fs.existsSync(dest)) {
  console.error(`File already exists: ${dest}`);
  process.exit(1);
}

const content = `---
title: ${JSON.stringify(title)}
description: ""
pubDate: ${today}
lang: ${lang}
tags: []
${project ? `project: ${project}\n` : ''}draft: true
---

`;

fs.writeFileSync(dest, content, 'utf8');
console.log(`Created ${dest}`);
