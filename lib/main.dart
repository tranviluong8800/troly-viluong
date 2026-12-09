import 'dart:async';
import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';
import 'models/app_models.dart';
import 'services/api_key_manager.dart';
import 'services/native_bridge.dart';
import 'services/sqlite_db_service.dart';
import 'services/weather_location_service.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  SystemChrome.setSystemUIOverlayStyle(const SystemUiOverlayStyle(
    statusBarColor: Colors.transparent,
    statusBarIconBrightness: Brightness.light,
    systemNavigationBarColor: Color(0xFF0C4A6E),
    systemNavigationBarIconBrightness: Brightness.light,
  ));
  await SqliteDbService.instance.seedOfflineDatasetsIfNeeded();
  runApp(const TroLyUnifiedApkApp());
}

class TroLyUnifiedApkApp extends StatelessWidget {
  const TroLyUnifiedApkApp({super.key});

  @override
  Widget build(BuildContext context) {
    return const MaterialApp(
      debugShowCheckedModeBanner: false,
      title: 'Trợ Lý Liquid 3D',
      home: UnifiedWebShell(),
    );
  }
}

class UnifiedWebShell extends StatefulWidget {
  const UnifiedWebShell({super.key});

  @override
  State<UnifiedWebShell> createState() => _UnifiedWebShellState();
}

class _UnifiedWebShellState extends State<UnifiedWebShell> {
  late final WebViewController _controller;
  StreamSubscription? _nativeSub;

  @override
  void initState() {
    super.initState();
    _initController();
    _initNativeRuntime();
  }

  void _initController() {
    final PlatformWebViewControllerCreationParams params =
        const PlatformWebViewControllerCreationParams();
    final ctrl = WebViewController.fromPlatformCreationParams(params)
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setBackgroundColor(const Color(0xFF0C4A6E))
      ..addJavaScriptChannel(
        'AndroidBridge',
        onMessageReceived: (JavaScriptMessage message) {
          _handleBridgeMessage(message.message);
        },
      )
      ..loadFlutterAsset('assets/web/index.html');

    if (ctrl.platform is AndroidWebViewController) {
      final androidCtrl = ctrl.platform as AndroidWebViewController;
      androidCtrl.setMediaPlaybackRequiresUserGesture(false);
    }

    _controller = ctrl;
  }

  Future<void> _initNativeRuntime() async {
    final prefs = await SharedPreferences.getInstance();
    if (prefs.getBool('lockscreen_assistant') ?? true) {
      await NativeBridge.startBackgroundService();
    }
    if (prefs.getBool('floating_bubble_enabled') ?? true) {
      await NativeBridge.showFloatingBubble();
    }

    _nativeSub = NativeBridge.events.listen((event) async {
      final type = event['type'] as String? ?? '';
      final payload = Map<String, dynamic>.from(event['payload'] as Map? ?? {});
      if (type == 'notification_read') {
        await SqliteDbService.instance.insertHistory(HistoryRecord(
          category: 'notification',
          title: '${payload['appName']}: ${payload['title']}',
          content: '${payload['spokenText']}',
          sourceApp: payload['appName'] as String?,
          timestamp: (payload['timestamp'] as int?) ?? DateTime.now().millisecondsSinceEpoch,
        ));
      }
      final jsPayload = jsonEncode({'type': type, 'payload': payload});
      _controller.runJavaScript('window.dispatchEvent(new CustomEvent("nativeEvent", { detail: $jsPayload }));');
    });
  }

  Future<void> _handleBridgeMessage(String raw) async {
    try {
      final data = jsonDecode(raw) as Map<String, dynamic>;
      final action = data['action'] as String? ?? '';

      switch (action) {
        case 'speak':
          final text = data['text'] as String? ?? '';
          final vol = (data['volume'] as num?)?.toDouble() ?? 0.9;
          final rate = (data['rate'] as num?)?.toDouble() ?? 1.0;
          final pitch = (data['pitch'] as num?)?.toDouble() ?? 1.0;
          await NativeBridge.updateTtsSettings(volume: vol, rate: rate, pitch: pitch);
          await NativeBridge.speakIndependent(text, normalize: true, interrupt: true);
          break;
        case 'openBatteryWhitelist':
          await NativeBridge.openChineseBatteryWhitelist();
          break;
        case 'requestIgnoreBattery':
          await NativeBridge.requestIgnoreBattery();
          break;
        case 'openNotificationListener':
          await NativeBridge.openNotificationListenerSettings();
          break;
        case 'openOverlaySettings':
          await NativeBridge.openOverlaySettings();
          break;
        case 'openAccessibilitySettings':
          await NativeBridge.openAccessibilitySettings();
          break;
        case 'openAppDetailsSettings':
          await NativeBridge.openAppDetailsSettings();
          break;
        case 'showMusicIsland':
          await NativeBridge.showMusicIsland(
            title: data['title'] as String? ?? 'Đang phát nhạc',
            playing: data['playing'] != false,
          );
          break;
        case 'hideMusicIsland':
          await NativeBridge.hideMusicIsland();
          break;
        case 'openSystemSetting':
          await NativeBridge.openSystemSetting(data['target'] as String? ?? '');
          break;
        case 'openExternalUrl':
          await NativeBridge.openExternalUrl(data['url'] as String? ?? '');
          break;
        case 'getInstalledApps':
          final apps = await NativeBridge.getInstalledApps();
          final payload = jsonEncode(apps.map((a) => {
            'id': a.packageName,
            'name': a.appName,
            'pkg': a.packageName,
          }).toList());
          _controller.runJavaScript('window.dispatchEvent(new CustomEvent("nativeInstalledApps", { detail: $payload }));');
          break;
        case 'syncWeather':
          await WeatherLocationService.instance.syncLocationAndWeather(speakAlert: true);
          break;
        case 'controlWifi':
          await NativeBridge.controlWifi(data['enable'] == true);
          break;
        case 'controlBluetooth':
          await NativeBridge.controlBluetooth(data['enable'] == true);
          break;
        case 'syncAssistantTile':
          await NativeBridge.syncAssistantTile(data['enabled'] == true);
          break;
        case 'setQuickSettingsTileVisible':
          await NativeBridge.setQuickSettingsTileVisible(data['visible'] != false);
          break;
        case 'requestAddQuickSettingsTile':
          await NativeBridge.requestAddQuickSettingsTile();
          break;
        case 'saveApiKeysConfig':
          final rawSlots = (data['slots'] as List<dynamic>? ?? [])
              .map((e) => ApiKeySlotConfig.fromJson(Map<String, dynamic>.from(e as Map)))
              .toList();
          final mode = data['routingMode'] == 'round_robin'
              ? AiRoutingMode.roundRobin
              : AiRoutingMode.priority;
          await ApiKeyManager.instance.saveSlots(rawSlots, mode);
          break;
        case 'resetApiKeyStatuses':
          await NativeBridge.resetApiKeyStatuses();
          break;
        case 'checkApiKeyStatus':
          final chkReqId = data['requestId'] as String? ?? '';
          final slotMap = Map<String, dynamic>.from(data['slot'] as Map? ?? {});
          final chkRes = await ApiKeyManager.instance.checkKeyStatus(ApiKeySlotConfig.fromJson(slotMap));
          final jsChk = jsonEncode({
            'type': 'api_key_check_result',
            'payload': {'requestId': chkReqId, ...chkRes},
          });
          _controller.runJavaScript('window.dispatchEvent(new CustomEvent("nativeEvent", { detail: $jsChk }));');
          break;
        case 'callAiWithFailover':
          final aiReqId = data['requestId'] as String? ?? '';
          final prompt = data['prompt'] as String? ?? '';
          final rawAiSlots = (data['slots'] as List<dynamic>? ?? [])
              .map((e) => ApiKeySlotConfig.fromJson(Map<String, dynamic>.from(e as Map)))
              .toList();
          final aiMode = data['routingMode'] == 'round_robin'
              ? AiRoutingMode.roundRobin
              : AiRoutingMode.priority;
          final outcome = await ApiKeyManager.instance.callWithAutoRotation(
            prompt: prompt,
            overrideSlots: rawAiSlots,
            overrideMode: aiMode,
          );
          final jsAi = jsonEncode({
            'type': 'ai_failover_result',
            'payload': {
              'requestId': aiReqId,
              'ok': outcome.ok,
              'reply': outcome.reply,
              'usedSlotNumber': outcome.usedSlot,
              'usedProviderName': outcome.usedProvider,
              'allExhausted': outcome.allExhausted,
              'failoverLog': outcome.noticeMessage,
              'slots': outcome.updatedSlots.map((s) => s.toJson()).toList(),
            },
          });
          _controller.runJavaScript('window.dispatchEvent(new CustomEvent("nativeEvent", { detail: $jsAi }));');
          break;
      }
    } catch (_) {
      // Ignore malformed bridge messages
    }
  }

  @override
  void dispose() {
    _nativeSub?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: const Color(0xFF0C4A6E),
      body: SafeArea(
        child: WebViewWidget(controller: _controller),
      ),
    );
  }
}
