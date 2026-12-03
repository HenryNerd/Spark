#!/usr/bin/env node
import { runCli } from '../spark.mjs';

await runCli({ packaged: true });
