#!/bin/bash
# 设备端一条龙（后台运行）：等开机 → 推送安装 → AOT → 启动 → 等内核就绪 → 截图 → device-verify
# 日志：/workspace/proma-android-logs/device-run.log；截图：/workspace/proma-android-shots/M0/
source /workspace/tools/env.sh
SHOTS=/workspace/proma-android-shots/${SHOT_DIR:-M0}; mkdir -p $SHOTS
APK=/workspace/proma-android/apps/android/app/build/outputs/apk/x64/debug/app-x64-debug.apk
ts() { date +%H:%M:%S; }
shot() { adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS >/dev/null 2>&1; sleep 5; adb exec-out screencap -p > "$SHOTS/$1.png" 2>/dev/null; echo "$(ts) 截图 $1"; }
echo "$(ts) 等待开机"
adb wait-for-device
until [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; do sleep 20; done
echo "$(ts) 已开机"; sleep 60
for k in window_animation_scale transition_animation_scale animator_duration_scale; do adb shell settings put global $k 0; done
adb shell settings put global package_verifier_enable 0
if [ "${SKIP_INSTALL:-0}" != 1 ]; then
  echo "$(ts) 推送 APK"; adb push "$APK" /data/local/tmp/proma.apk | tail -1
  echo "$(ts) pm install"; adb shell pm install -r -g /data/local/tmp/proma.apk
  adb shell pm list packages | grep -q ai.proma.android || { echo "$(ts) 安装失败"; adb logcat -d -b all | grep -iE "WATCHDOG|FATAL" | tail -5; exit 1; }
  echo "$(ts) AOT 编译"; adb shell cmd package compile -m speed -f ai.proma.android
fi
adb logcat -c
echo "$(ts) 启动"; adb shell am start -n ai.proma.android/.ui.MainActivity
sleep 30; shot 10-splash
for i in $(seq 1 240); do
  l=$(adb logcat -d -s PromaCore:* PromaInstaller:* 2>/dev/null | grep -E "内核就绪|安装失败|启动 Node 失败|安装完成" | tail -3)
  [ -n "$l" ] && echo "$l"
  echo "$l" | grep -q "内核就绪" && break
  echo "$l" | grep -qE "安装失败|启动 Node 失败" && { shot 11-failed; adb logcat -d -s PromaCore:* | tail -40; exit 2; }
  [ $((i % 10)) -eq 0 ] && { adb shell "run-as ai.proma.android sh -c 'du -s /data/data/ai.proma.android/usr.staging /data/data/ai.proma.android/core.staging /data/data/ai.proma.android/usr /data/data/ai.proma.android/core 2>/dev/null'" | tr '\n' ' '; echo " $(ts)"; }
  sleep 15
done
echo "$(ts) 内核就绪"; sleep 45; shot 12-ui-loaded
[ "${SAVE_SNAPSHOT:-1}" = 1 ] && { echo "$(ts) 保存快照 unpacked"; adb emu avd snapshot save unpacked; }
cd /workspace/proma-android/android/test && node device-verify.mjs ${SUITES:-m0 m1 m2} 2>&1
shot 13-after-verify
adb shell "run-as ai.proma.android tail -60 logs/core.log" > /workspace/proma-android-logs/device-core.log 2>&1
echo "$(ts) DEVICE_RUN_DONE"
