#!/bin/sh
# Runs inside reactivecircus/android-emulator-runner.
#
# The action executes each line of an inline script as its own `sh -c`, which
# breaks multi-line `if` blocks. Keeping the test in one file lets it run as a
# single shell, and makes it rerunnable on any booted emulator.
set -eu

APK=build-output/nova-os.apk

adb install "$APK"
adb shell pm path com.novaos.app
adb shell am start -W -n com.novaos.app/.MainActivity
sleep 10

PID=$(adb shell pidof com.novaos.app | tr -d '\r')
echo "App pid: $PID"
if [ -z "$PID" ]; then
  echo "App is not running 10s after launch."
  adb logcat -d -t 400
  exit 1
fi

# Replace the installed copy: the same path an Android update uses.
adb install -r "$APK"
adb shell pm path com.novaos.app
