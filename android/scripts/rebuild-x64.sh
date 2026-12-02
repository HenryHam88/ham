#!/bin/bash
# 全量重建 x64 debug：server(--android，含界面) → package-core → gradle。日志 /workspace/proma-android-logs/rebuild.log
source /workspace/tools/env.sh
set -o pipefail
L=/workspace/proma-android-logs/rebuild.log; : > $L
cd /workspace/proma-android/apps/server && bun run scripts/build.ts --android --skip-cli >> $L 2>&1 || { echo "REBUILD_FAIL server" >> $L; exit 1; }
cd /workspace/proma-android && node android/scripts/package-core.mjs >> $L 2>&1 || { echo "REBUILD_FAIL package" >> $L; exit 1; }
cd apps/android && ./gradlew ${GRADLE_TASKS:-assembleX64Debug} >> $L 2>&1 || { echo "REBUILD_FAIL gradle" >> $L; exit 1; }
echo REBUILD_OK >> $L
