import 'dart:async';
import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import 'native_bridge.dart';

enum AiRoutingMode { priority, roundRobin }

enum ApiSlotStatus { active, cooldown, disabled, error, empty }

class ApiKeySlotConfig {
  final int slot;
  final String id;
  final String provider;
  final String name;
  final String key;
  final int priority;
  final bool enabled;
  final ApiSlotStatus status;
  final String customUrl;
  final String model;
  final int? cooldownUntilMs;

  const ApiKeySlotConfig({
    required this.slot,
    required this.id,
    required this.provider,
    required this.name,
    required this.key,
    required this.priority,
    required this.enabled,
    required this.status,
    this.customUrl = '',
    this.model = '',
    this.cooldownUntilMs,
  });

  ApiKeySlotConfig copyWith({
    String? provider,
    String? name,
    String? key,
    int? priority,
    bool? enabled,
    ApiSlotStatus? status,
    String? customUrl,
    String? model,
    int? cooldownUntilMs,
    bool clearCooldown = false,
  }) {
    return ApiKeySlotConfig(
      slot: slot,
      id: id,
      provider: provider ?? this.provider,
      name: name ?? this.name,
      key: key ?? this.key,
      priority: priority ?? this.priority,
      enabled: enabled ?? this.enabled,
      status: status ?? this.status,
      customUrl: customUrl ?? this.customUrl,
      model: model ?? this.model,
      cooldownUntilMs: clearCooldown ? null : (cooldownUntilMs ?? this.cooldownUntilMs),
    );
  }

  Map<String, dynamic> toJson() => {
        'slot': slot,
        'id': id,
        'provider': provider,
        'name': name,
        'key': key,
        'priority': priority,
        'enabled': enabled,
        'status': status.name,
        'customUrl': customUrl,
        'model': model,
        if (cooldownUntilMs != null) 'cooldownUntil': cooldownUntilMs,
      };

  factory ApiKeySlotConfig.fromJson(Map<String, dynamic> json) {
    final stName = (json['status'] as String?) ?? 'empty';
    final status = ApiSlotStatus.values.firstWhere(
      (e) => e.name == stName,
      orElse: () => (json['key'] as String? ?? '').trim().isNotEmpty
          ? ApiSlotStatus.active
          : ApiSlotStatus.empty,
    );
    return ApiKeySlotConfig(
      slot: (json['slot'] as num?)?.toInt() ?? 1,
      id: (json['id'] as String?) ?? 'slot_1',
      provider: (json['provider'] as String?) ?? 'gemini',
      name: (json['name'] as String?) ?? 'Google Gemini',
      key: (json['key'] as String?) ?? '',
      priority: (json['priority'] as num?)?.toInt() ?? 1,
      enabled: json['enabled'] != false,
      status: status,
      customUrl: (json['customUrl'] as String?) ?? '',
      model: (json['model'] as String?) ?? '',
      cooldownUntilMs: (json['cooldownUntil'] as num?)?.toInt(),
    );
  }
}

class AiRotationOutcome {
  final bool ok;
  final String reply;
  final String usedProvider;
  final int? usedSlot;
  final bool allExhausted;
  final String noticeMessage;
  final List<ApiKeySlotConfig> updatedSlots;

  const AiRotationOutcome({
    required this.ok,
    required this.reply,
    required this.usedProvider,
    this.usedSlot,
    required this.allExhausted,
    required this.noticeMessage,
    required this.updatedSlots,
  });
}

class ApiKeyManager {
  ApiKeyManager._();
  static final ApiKeyManager instance = ApiKeyManager._();

  static const String _prefsKeysKey = 'troly_dart_api_keys_v2';
  static const String _prefsModeKey = 'troly_dart_routing_mode_v2';
  static const String _prefsCursorKey = 'troly_dart_rr_cursor_v2';
  static const int cooldownDurationMs = 30 * 60 * 1000;

  static const String allExhaustedUserNotice =
      'Tất cả 7 nguồn API miễn phí hiện đã hết lượt (429 Cooldown) hoặc đang lỗi. Vui lòng kiểm tra Key trong Cài đặt hoặc chờ hết Cooldown.';

  Future<List<ApiKeySlotConfig>> loadSlots() async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString(_prefsKeysKey);
    if (raw == null || raw.isEmpty) return [];
    try {
      final list = jsonDecode(raw) as List<dynamic>;
      return list
          .map((e) => ApiKeySlotConfig.fromJson(Map<String, dynamic>.from(e as Map)))
          .toList();
    } catch (_) {
      return [];
    }
  }

  Future<void> saveSlots(List<ApiKeySlotConfig> slots, AiRoutingMode mode) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_prefsKeysKey, jsonEncode(slots.map((e) => e.toJson()).toList()));
    await prefs.setString(_prefsModeKey, mode == AiRoutingMode.roundRobin ? 'round_robin' : 'priority');
    await NativeBridge.saveApiKeysConfig(
      slots.map((e) => e.toJson()).toList(),
      mode == AiRoutingMode.roundRobin ? 'round_robin' : 'priority',
    );
  }

  /// Auto-rotating failover across 7 API key slots:
  /// If API 1 returns HTTP 429/402/401/403/5xx, immediately rotates to API 2 within <1 second.
  Future<AiRotationOutcome> callWithAutoRotation({
    required String prompt,
    List<ApiKeySlotConfig>? overrideSlots,
    AiRoutingMode? overrideMode,
  }) async {
    final prefs = await SharedPreferences.getInstance();
    var slots = List<ApiKeySlotConfig>.from(overrideSlots ?? await loadSlots());
    final mode = overrideMode ??
        (prefs.getString(_prefsModeKey) == 'round_robin'
            ? AiRoutingMode.roundRobin
            : AiRoutingMode.priority);

    // Delegate encrypted execution through Kotlin Keystore + HttpURLConnection engine first
    try {
      final nativeRes = await NativeBridge.callAiWithFailover(
        prompt: prompt,
        slots: slots.map((e) => e.toJson()).toList(),
        routingMode: mode == AiRoutingMode.roundRobin ? 'round_robin' : 'priority',
      );
      if (nativeRes.isNotEmpty) {
        final ok = nativeRes['ok'] == true;
        final rawUpdated = nativeRes['slots'] as List<dynamic>? ?? [];
        final parsedSlots = rawUpdated
            .map((e) => ApiKeySlotConfig.fromJson(Map<String, dynamic>.from(e as Map)))
            .toList();
        if (parsedSlots.isNotEmpty) {
          slots = parsedSlots;
        }
        return AiRotationOutcome(
          ok: ok,
          reply: nativeRes['reply'] as String? ?? '',
          usedProvider: nativeRes['usedProviderName'] as String? ?? '',
          usedSlot: (nativeRes['usedSlotNumber'] as num?)?.toInt(),
          allExhausted: nativeRes['allExhausted'] == true,
          noticeMessage: nativeRes['failoverLog'] as String? ?? '',
          updatedSlots: slots,
        );
      }
    } catch (_) {
      // Fallback to Dart HTTP engine below
    }

    final now = DateTime.now().millisecondsSinceEpoch;
    final usableIndices = <int>[];
    for (int i = 0; i < slots.length; i++) {
      var s = slots[i];
      if (!s.enabled) {
        slots[i] = s.copyWith(status: ApiSlotStatus.disabled);
        continue;
      }
      if (s.key.trim().isEmpty) {
        slots[i] = s.copyWith(status: ApiSlotStatus.empty);
        continue;
      }
      if (s.status == ApiSlotStatus.cooldown && s.cooldownUntilMs != null && now >= s.cooldownUntilMs!) {
        s = s.copyWith(status: ApiSlotStatus.active, clearCooldown: true);
        slots[i] = s;
      }
      if (s.status == ApiSlotStatus.active) {
        usableIndices.add(i);
      }
    }

    usableIndices.sort((a, b) {
      final cmp = slots[a].priority.compareTo(slots[b].priority);
      return cmp != 0 ? cmp : slots[a].slot.compareTo(slots[b].slot);
    });

    List<int> ordered = usableIndices;
    if (mode == AiRoutingMode.roundRobin && usableIndices.length > 1) {
      final cursor = prefs.getInt(_prefsCursorKey) ?? 0;
      final offset = cursor % usableIndices.length;
      await prefs.setInt(_prefsCursorKey, (cursor + 1) % usableIndices.length);
      ordered = [...usableIndices.sublist(offset), ...usableIndices.sublist(0, offset)];
    }

    final logs = <String>[];
    for (final idx in ordered) {
      final candidate = slots[idx];
      final res = await _invokeDartHttpProvider(candidate, prompt);
      if (res.ok && res.reply.isNotEmpty) {
        await saveSlots(slots, mode);
        return AiRotationOutcome(
          ok: true,
          reply: res.reply,
          usedProvider: candidate.name,
          usedSlot: candidate.slot,
          allExhausted: false,
          noticeMessage: logs.join(' '),
          updatedSlots: slots,
        );
      }

      if (res.httpCode == 429 || res.httpCode == 402) {
        slots[idx] = candidate.copyWith(
          status: ApiSlotStatus.cooldown,
          cooldownUntilMs: DateTime.now().millisecondsSinceEpoch + cooldownDurationMs,
        );
        logs.add('#${candidate.slot} (${candidate.name}) lỗi ${res.httpCode} -> chuyển ngay.');
      } else if (res.httpCode == 401 || res.httpCode == 403) {
        slots[idx] = candidate.copyWith(status: ApiSlotStatus.error);
        logs.add('#${candidate.slot} (${candidate.name}) sai Key (${res.httpCode}).');
      } else {
        logs.add('#${candidate.slot} (${candidate.name}) lỗi mạng/HTTP ${res.httpCode}.');
      }
    }

    await saveSlots(slots, mode);
    final anyConfigured = slots.any((s) => s.enabled && s.key.trim().isNotEmpty);
    return AiRotationOutcome(
      ok: false,
      reply: anyConfigured ? allExhaustedUserNotice : 'Chưa có API Key hợp lệ.',
      usedProvider: '',
      allExhausted: anyConfigured,
      noticeMessage: logs.join(' '),
      updatedSlots: slots,
    );
  }

  Future<Map<String, dynamic>> checkKeyStatus(ApiKeySlotConfig slot) async {
    try {
      final nativeRes = await NativeBridge.checkApiKeyStatus(slot.toJson());
      if (nativeRes.isNotEmpty) return nativeRes;
    } catch (_) {
      // Fallback below
    }
    final cleanKey = slot.key.trim();
    if (cleanKey.isEmpty) {
      return {'ok': false, 'status': 'empty', 'message': '❌ Chưa nhập Key'};
    }
    return {'ok': false, 'status': 'error', 'message': '❌ Không thể kiểm tra ngoại tuyến'};
  }

  Future<List<ApiKeySlotConfig>> checkAllKeysStatus() async {
    final slots = await loadSlots();
    final updated = <ApiKeySlotConfig>[];
    for (final s in slots) {
      if (!s.enabled || s.key.trim().isEmpty) {
        updated.add(s);
        continue;
      }
      final res = await checkKeyStatus(s);
      final stStr = res['status'] as String? ?? 'error';
      final nextSt = ApiSlotStatus.values.firstWhere(
        (e) => e.name == stStr,
        orElse: () => ApiSlotStatus.error,
      );
      updated.add(s.copyWith(status: nextSt));
    }
    return updated;
  }

  Future<_DartHttpResult> _invokeDartHttpProvider(ApiKeySlotConfig slot, String prompt) async {
    const systemPrompt = 'Bạn là trợ lý giọng nói tiếng Việt thân thiện cho anh Lương. Trả lời ngắn gọn.';
    try {
      final key = slot.key.trim();
      if (slot.provider == 'gemini') {
        final model = slot.model.isNotEmpty ? slot.model : 'gemini-2.5-flash';
        final uri = Uri.parse(
          'https://generativelanguage.googleapis.com/v1beta/models/$model:generateContent?key=${Uri.encodeComponent(key)}',
        );
        final r = await http
            .post(
              uri,
              headers: {'Content-Type': 'application/json'},
              body: jsonEncode({
                'contents': [
                  {
                    'parts': [
                      {'text': '$systemPrompt\nCâu hỏi: $prompt'}
                    ]
                  }
                ]
              }),
            )
            .timeout(const Duration(seconds: 12));
        if (r.statusCode >= 200 && r.statusCode < 300) {
          final data = jsonDecode(r.body) as Map<String, dynamic>;
          final text = (((data['candidates'] as List?)?.firstOrNull as Map?)?['content']?['parts'] as List?)
              ?.firstOrNull?['text'] as String?;
          return _DartHttpResult(text != null && text.isNotEmpty, r.statusCode, text ?? '');
        }
        return _DartHttpResult(false, r.statusCode, '');
      }

      final url = switch (slot.provider) {
        'openai' => 'https://api.openai.com/v1/chat/completions',
        'groq' => 'https://api.groq.com/openai/v1/chat/completions',
        'openrouter' => 'https://openrouter.ai/api/v1/chat/completions',
        'deepseek' => 'https://api.deepseek.com/chat/completions',
        'mistral' => 'https://api.mistral.ai/v1/chat/completions',
        'together' => 'https://api.together.xyz/v1/chat/completions',
        'huggingface' => 'https://router.huggingface.co/v1/chat/completions',
        'custom' => slot.customUrl,
        _ => '',
      };
      if (!url.startsWith('http')) return const _DartHttpResult(false, 400, '');
      final r = await http
          .post(
            Uri.parse(url),
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer $key',
            },
            body: jsonEncode({
              'model': slot.model.isNotEmpty ? slot.model : 'gpt-4o-mini',
              'messages': [
                {'role': 'system', 'content': systemPrompt},
                {'role': 'user', 'content': prompt},
              ],
            }),
          )
          .timeout(const Duration(seconds: 12));
      if (r.statusCode >= 200 && r.statusCode < 300) {
        final data = jsonDecode(r.body) as Map<String, dynamic>;
        final text = ((data['choices'] as List?)?.firstOrNull as Map?)?['message']?['content'] as String?;
        return _DartHttpResult(text != null && text.isNotEmpty, r.statusCode, text ?? '');
      }
      return _DartHttpResult(false, r.statusCode, '');
    } catch (_) {
      return const _DartHttpResult(false, 500, '');
    }
  }
}

class _DartHttpResult {
  final bool ok;
  final int httpCode;
  final String reply;
  const _DartHttpResult(this.ok, this.httpCode, this.reply);
}
