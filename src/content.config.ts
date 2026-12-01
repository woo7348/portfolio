import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

const work = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/work' }),
  schema: z.object({
    title: z.string(),
    summary: z.string(),
    category: z.string(),
    order: z.number(),
    featured: z.boolean().default(false),
    role: z.string(),
    stack: z.array(z.string()),
    metric: z.object({ value: z.string(), label: z.string() }),
    problem: z.string(),
    decision: z.string(),
    contribution: z.string(),
    result: z.string(),
  }),
});

const blog = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/blog' }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    date: z.coerce.date(),
    category: z.enum(['Troubleshooting', 'TIL', 'Projects', 'Study']),
    tags: z.array(z.string()).default([]),
    draft: z.boolean().default(false),
  }),
});

export const collections = { work, blog };
