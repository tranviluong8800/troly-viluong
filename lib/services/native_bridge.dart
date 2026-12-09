import 'dart:async';
import 'package:flutter/services.dart';
import '../models/app_models.dart';

class NativeBridge {
  static const MethodChannel _method = MethodChannel('com.troly.liquid3d/native');
  static const EventChannel _events = EventChannel('com.troly.liquid3d/events');

  static Stream<Map<String, dynamic>>? _eventStream;

  static Stream<Map<String, dynamic>> get events {
    _eventStream ??= _events
        .receiveBroadcastStream()
        .map((event) => Map<String, dynamic>.from(event as Map));
    return _eventStream!;
  }

  static Future<List<InstalledAppInfo>> getInstalledApps() async {
    try {
      final raw = await _method.invokeMethod<List<dynamic>>('getInstalledApps');
      if (raw == null) return [];
      return raw.map((item) {
        final m = Map<String, dynamic>.from(item as Map);
        return InstalledAppInfo(
          packageName: m['packageName'] as String? ?? '',
          appName: m['appName'] as String? ?? '',
          iconBase64: m['iconBase64'] as String? ?? '',
        );
      }).toList();
    } catch (_) {
      return [];
    }
  }

  static Future<Map<String, bool>> checkNativePermissions() async {
    try {
      final raw = await _method.invokeMethod<Map<dynamic, dynamic>>('checkNativePermissions');
      if (raw == null) return {};
      return raw.map((k, v) => MapEntry(k.toString(), v == true));
    } catch (_) {
      return {};
    }
  }

  static Future<void> openOverlaySettings() => _method.invokeMethod('openOverlaySettings');
  static Future<void> openNotificationListenerSettings() =>
      _method.invokeMethod('openNotificationListenerSettings');
  static Future<void> openAccessibilitySettings() =>
      _method.invokeMethod('openAccessibilitySettings');
  static Future<void> openAppDetailsSettings() =>
      _method.invokeMethod('openAppDetailsSettings');

  static Future<String> openChineseBatteryWhitelist() async {
    final res = await _method.invokeMethod<String>('openBatteryWhitelist');
    return res ?? 'android';
  }

  static Future<void> requestIgnoreBattery() => _method.invokeMethod('requestIgnoreBattery');

  static Future<void> startBackgroundService() => _method.invokeMethod('startBackgroundService');
  static Future<void> stopBackgroundService() => _method.invokeMethod('stopBackgroundService');
  static Future<void> updateHotwordConfig() => _method.invokeMethod('updateHotwordConfig');

  static Future<void> showFloatingBubble({bool listening = false}) =>
      _method.invokeMethod('showFloatingBubble', {'listening': listening});

  static Future<void> hideFloatingBubble() => _method.invokeMethod('hideFloatingBubble');

  static Future<void> setBubbleListening(bool listening) =>
      _method.invokeMethod('setBubbleListening', {'listening': listening});

  static Future<void> showMusicIsland({required String title, required bool playing}) =>
      _method.invokeMethod('showMusicIsland', {'title': title, 'playing': playing});

  static Future<void> hideMusicIsland() => _method.invokeMethod('hideMusicIsland');

  static Future<void> speakIndependent(
    String text, {
    bool normalize = true,
    bool interrupt = false,
  }) =>
      _method.invokeMethod('speakIndependent', {
        'text': text,
        'normalize': normalize,
        'interrupt': interrupt,
      });

  static Future<void> updateTtsSettings({
    required double volume,
    required double rate,
    required double pitch,
  }) =>
      _method.invokeMethod('updateTtsSettings', {
        'volume': volume,
        'rate': rate,
        'pitch': pitch,
      });

  static Future<void> stopSpeaking() => _method.invokeMethod('stopSpeaking');

  static Future<String> normalizeForSpeech(String text) async {
    try {
      final res = await _method.invokeMethod<String>('normalizeForSpeech', {'text': text});
      return res ?? text;
    } catch (_) {
      return text;
    }
  }

  static Future<String> controlWifi(bool enable) async {
    final res = await _method.invokeMethod<String>('controlWifi', {'enable': enable});
    return res ?? 'done';
  }

  static Future<String> controlBluetooth(bool enable) async {
    final res = await _method.invokeMethod<String>('controlBluetooth', {'enable': enable});
    return res ?? 'done';
  }

  static Future<void> setSystemVolume(int percent) =>
      _method.invokeMethod('setSystemVolume', {'percent': percent});

  static Future<bool> openAppByName(String name) async {
    final res = await _method.invokeMethod<bool>('openAppByName', {'name': name});
    return res ?? false;
  }

  static Future<bool> makePhoneCall(String phone) async {
    final res = await _method.invokeMethod<bool>('makePhoneCall', {'phone': phone});
    return res ?? false;
  }

  static Future<void> composeSms(String phone, String body) =>
      _method.invokeMethod('composeSms', {'phone': phone, 'body': body});

  static Future<void> openSystemSetting(String target) =>
      _method.invokeMethod('openSystemSetting', {'target': target});

  static Future<void> openExternalUrl(String url) =>
      _method.invokeMethod('openExternalUrl', {'url': url});

  static Future<void> syncAssistantTile(bool enabled) =>
      _method.invokeMethod('syncAssistantTile', {'enabled': enabled});

  static Future<void> setQuickSettingsTileVisible(bool visible) =>
      _method.invokeMethod('setQuickSettingsTileVisible', {'visible': visible});

  static Future<String> requestAddQuickSettingsTile() async {
    try {
      final res = await _method.invokeMethod<String>('requestAddQuickSettingsTile');
      return res ?? 'manual';
    } catch (_) {
      return 'manual';
    }
  }

  static Future<void> saveApiKeysConfig(
    List<Map<String, dynamic>> slots,
    String routingMode,
  ) async {
    try {
      await _method.invokeMethod('saveApiKeysConfig', {
        'slots': slots,
        'routingMode': routingMode,
      });
    } catch (_) {
      // ignore
    }
  }

  static Future<List<Map<String, dynamic>>> resetApiKeyStatuses() async {
    try {
      final raw = await _method.invokeMethod<List<dynamic>>('resetApiKeyStatuses');
      if (raw == null) return [];
      return raw.map((e) => Map<String, dynamic>.from(e as Map)).toList();
    } catch (_) {
      return [];
    }
  }

  static Future<Map<String, dynamic>> checkApiKeyStatus(Map<String, dynamic> slot) async {
    try {
      final raw = await _method.invokeMethod<Map<dynamic, dynamic>>('checkApiKeyStatus', {'slot': slot});
      return raw != null ? Map<String, dynamic>.from(raw) : {};
    } catch (_) {
      return {};
    }
  }

  static Future<Map<String, dynamic>> callAiWithFailover({
    required String prompt,
    required List<Map<String, dynamic>> slots,
    required String routingMode,
  }) async {
    try {
      final raw = await _method.invokeMethod<Map<dynamic, dynamic>>('callAiWithFailover', {
        'prompt': prompt,
        'slots': slots,
        'routingMode': routingMode,
      });
      return raw != null ? Map<String, dynamic>.from(raw) : {};
    } catch (_) {
      return {};
    }
  }
}
