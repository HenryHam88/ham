#!/bin/bash
# 模拟器调优 + 安装（后台运行，日志写 /workspace/proma-android-logs/install.log）
source /workspace/tools/env.sh
set -x
for k in window_animation_scale transition_animation_scale animator_duration_scale; do adb shell settings put global $k 0; done
for p in com.google.android.youtube com.google.android.apps.maps com.google.android.gm com.android.chrome com.google.android.apps.photos com.google.android.music com.google.android.videos com.google.android.apps.docs com.google.android.googlequicksearchbox com.android.dialer com.android.messaging com.google.android.apps.messaging com.android.camera2 com.google.android.calendar com.android.contacts com.google.android.apps.wellbeing com.google.android.apps.youtube.music; do
  adb shell pm disable-user --user 0 $p 2>&1 | tail -1
done
adb shell settings put global package_verifier_enable 0
adb shell settings put global verifier_verify_adb_installs 0
time adb install -r -g /workspace/proma-android/apps/android/app/build/outputs/apk/x64/debug/app-x64-debug.apk
time adb shell cmd package compile -m speed -f ai.proma.android
echo INSTALL_DONE
