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

  try {
    await SqliteDbService.instance
        .seedOfflineDatasetsIfNeeded()
        .timeout(const Duration(seconds: 6));
  } catch (_) {}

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
  bool _isLoading = true;
  String? _debugMessage;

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
      ..addJavaScriptChannel(
        'DebugLog',
        onMessageReceived: (JavaScriptMessage message) {
          if (mounted && message.message.toLowerCase().contains('error')) {
            setState(() => _debugMessage = 'JS Error: ${message.message}');
          }
        },
      )
      ..setNavigationDelegate(
        NavigationDelegate(
          onPageStarted: (_) {
            if (mounted) {
              setState(() {
                _isLoading = true;
                _debugMessage = null;
              });
            }
          },
          onPageFinished: (url) async {
            if (mounted) {
              setState(() => _isLoading = false);
            }
            try {
              await _controller.runJavaScript('''
                window.onerror = function(msg, src, line, col, err) {
                  if (window.DebugLog) DebugLog.postMessage(msg + " @ " + line);
                };
                window.addEventListener("unhandledrejection", function(e) {
                  if (window.DebugLog) DebugLog.postMessage("Promise: " + (e.reason && e.reason.message ? e.reason.message : e.reason));
                });
              ''');
            } catch (_) {}
          },
          onWebResourceError: (WebResourceError error) {
            if ((error.isForMainFrame ?? true) && mounted) {
              setState(() {
                _isLoading = false;
                _debugMessage =
                    'WebView lỗi (${error.errorCode}): ${error.description} [${error.url ?? ''}]';
              });
            }
          },
        ),
      );

    if (ctrl.platform is AndroidWebViewController) {
      final androidCtrl = ctrl.platform as AndroidWebViewController;
      androidCtrl.setMediaPlaybackRequiresUserGesture(false);
    }

    _controller = ctrl;
    _loadWebEntry();
  }

  Future<void> _loadWebEntry() async {
    const candidates = [
      'assets/web/index.html',
      'web/index.html',
      'assets/index.html',
    ];

    for (final path in candidates) {
      try {
        await rootBundle.loadString(path);
        await _controller.loadFlutterAsset(path);
        return;
      } catch (_) {}
    }

    if (mounted) {
      setState(() {
        _isLoading = false;
        _debugMessage =
            'Không tìm thấy index.html trong bundle (đã thử: assets/web/index.html, web/index.html, assets/index.html). Kiểm tra lại file và pubspec.yaml.';
      });
    }
  }

  Future<void> _initNativeRuntime() async {
    try {
      final prefs = await SharedPreferences.getInstance()
          .timeout(const Duration(seconds: 4));
      if (prefs.getBool('lockscreen_assistant') ?? true) {
        await NativeBridge.startBackgroundService()
            .timeout(const Duration(seconds: 4));
      }
      if (prefs.getBool('floating_bubble_enabled') ?? true) {
        await NativeBridge.showFloatingBubble()
            .timeout(const Duration(seconds: 4));
      }
    } catch (_) {}

    try {
      _nativeSub = NativeBridge.events.listen((event) async {
        final type = event['type'] as String? ?? '';
        final payload =
            Map<String, dynamic>.from(event['payload'] as Map? ?? {});
        if (type == 'notification_read') {
          await SqliteDbService.instance.insertHistory(HistoryRecord(
            category: 'notification',
            title: '${payload['appName']}: ${payload['title']}',
            content: '${payload['spokenText']}',
            sourceApp: payload['appName'] as String?,
            timestamp: (payload['timestamp'] as int?) ??
                DateTime.now().millisecondsSinceEpoch,
          ));
        }
        final jsPayload = jsonEncode({'type': type, 'payload': payload});
        _controller.runJavaScript(
          'window.dispatchEvent(new CustomEvent("nativeEvent", { detail: $jsPayload }));',
        );
      });
    } catch (_) {}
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
          await NativeBridge.updateTtsSettings(
              volume: vol, rate: rate, pitch: pitch);
          await NativeBridge.speakIndependent(text,
              normalize: true, interrupt: true);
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
          final payload = jsonEncode(apps
              .map((a) => {
                    'id': a.packageName,
                    'name': a.appName,
                    'pkg': a.packageName,
                  })
              .toList());
          _controller.runJavaScript(
            'window.dispatchEvent(new CustomEvent("nativeInstalledApps", { detail: $payload }));',
          );
          break;
        case 'syncWeather':
          await WeatherLocationService.instance
              .syncLocationAndWeather(speakAlert: true);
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
          await NativeBridge.setQuickSettingsTileVisible(
              data['visible'] != false);
          break;
        case 'requestAddQuickSettingsTile':
          await NativeBridge.requestAddQuickSettingsTile();
          break;
        case 'saveApiKeysConfig':
          final rawSlots = (data['slots'] as List<dynamic>? ?? [])
              .map((e) =>
                  ApiKeySlotConfig.fromJson(Map<String, dynamic>.from(e as Map)))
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
          final slotMap =
              Map<String, dynamic>.from(data['slot'] as Map? ?? {});
          final chkRes = await ApiKeyManager.instance
              .checkKeyStatus(ApiKeySlotConfig.fromJson(slotMap));
          final jsChk = jsonEncode({
            'type': 'api_key_check_result',
            'payload': {'requestId': chkReqId, ...chkRes},
          });
          _controller.runJavaScript(
            'window.dispatchEvent(new CustomEvent("nativeEvent", { detail: $jsChk }));',
          );
          break;
        case 'callAiWithFailover':
          final aiReqId = data['requestId'] as String? ?? '';
          final prompt = data['prompt'] as String? ?? '';
          final rawAiSlots = (data['slots'] as List<dynamic>? ?? [])
              .map((e) =>
                  ApiKeySlotConfig.fromJson(Map<String, dynamic>.from(e as Map)))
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
          _controller.runJavaScript(
            'window.dispatchEvent(new CustomEvent("nativeEvent", { detail: $jsAi }));',
          );
          break;
      }
    } catch (_) {}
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
        child: Stack(
          children: [
            if (_debugMessage == null) WebViewWidget(controller: _controller),
            if (_debugMessage != null)
              Center(
                child: Padding(
                  padding: const EdgeInsets.all(24),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(
                        _debugMessage!,
                        style: const TextStyle(color: Colors.white, fontSize: 15),
                        textAlign: TextAlign.center,
                      ),
                      const SizedBox(height: 16),
                      ElevatedButton(
                        onPressed: () {
                          setState(() {
                            _isLoading = true;
                            _debugMessage = null;
                          });
                          _loadWebEntry();
                        },
                        child: const Text('Tải lại'),
                      ),
                    ],
                  ),
                ),
              ),
            if (_isLoading && _debugMessage == null)
              const Center(
                child: CircularProgressIndicator(color: Colors.white),
              ),
          ],
        ),
      ),
    );
  }
}
