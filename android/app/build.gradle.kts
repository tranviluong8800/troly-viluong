name: Build Debug APK
on:
  push:
    branches: [ main ]
  workflow_dispatch:
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with:
          distribution: 'temurin'
          java-version: '17'
      - uses: subosito/flutter-action@v2
        with:
          flutter-version: '3.32.5'
          channel: 'stable'
      - run: flutter pub get
      - name: Fix Android project
        run: |
          rm -rf android
          flutter create . --org com.example --project-name vi_luong_ai_business --platforms android
          flutter pub get
      - name: Patch SDK versions
        run: |
          python3 -c "
          import pathlib
          p = pathlib.Path('android/app/build.gradle.kts')
          t = p.read_text()
          t = t.replace('compileSdk = flutter.compileSdkVersion', 'compileSdk = 36')
          t = t.replace('ndkVersion = flutter.ndkVersion', 'ndkVersion = \"27.0.12077973\"')
          t = t.replace('minSdk = flutter.minSdkVersion', 'minSdk = 24')
          t = t.replace('targetSdk = flutter.targetSdkVersion', 'targetSdk = 36')
          p.write_text(t)
          print(p.read_text())
          "
      - run: flutter build apk --debug
      - uses: actions/upload-artifact@v4
        with:
          name: app-debug
          path: build/app/outputs/flutter-apk/app-debug.apk
