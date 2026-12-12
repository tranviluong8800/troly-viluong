package com.troly.liquid3d

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

object ApiKeyManager {
    private const val PREFS_NAME = "troly_secure_api_keys_prefs"
    private const val KEY_ENCRYPTED_PAYLOAD = "encrypted_keys_config_v2"
    private const val KEY_ROUTING_MODE = "routing_mode_v2"
    private const val KEY_RR_CURSOR = "rr_cursor_v2"
    private const val KEYSTORE_ALIAS = "troly_api_keys_aes_v1"
    private const val COOLDOWN_MS = 30L * 60L * 1000L

    private fun getOrCreateSecretKey(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = ks.getKey(KEYSTORE_ALIAS, null) as? SecretKey
        if (existing != null) return existing

        val kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        val spec = KeyGenParameterSpec.Builder(
            KEYSTORE_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        kg.init(spec)
        return kg.generateKey()
    }

    private fun encryptString(plainText: String): String {
        return try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, getOrCreateSecretKey())
            val iv = cipher.iv
            val encrypted = cipher.doFinal(plainText.toByteArray(Charsets.UTF_8))
            val ivB64 = Base64.encodeToString(iv, Base64.NO_WRAP)
            val dataB64 = Base64.encodeToString(encrypted, Base64.NO_WRAP)
            "GCM:$ivB64:$dataB64"
        } catch (_: Exception) {
            "PLAIN:" + Base64.encodeToString(plainText.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
        }
    }

    private fun decryptString(encoded: String): String {
        return try {
            if (encoded.startsWith("GCM:")) {
                val parts = encoded.split(":", limit = 3)
                if (parts.size == 3) {
                    val iv = Base64.decode(parts[1], Base64.NO_WRAP)
                    val data = Base64.decode(parts[2], Base64.NO_WRAP)
                    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                    cipher.init(Cipher.DECRYPT_MODE, getOrCreateSecretKey(), GCMParameterSpec(128, iv))
                    return String(cipher.doFinal(data), Charsets.UTF_8)
                }
            } else if (encoded.startsWith("PLAIN:")) {
                val b64 = encoded.removePrefix("PLAIN:")
                return String(Base64.decode(b64, Base64.NO_WRAP), Charsets.UTF_8)
            }
            "[]"
        } catch (_: Exception) {
            "[]"
        }
    }

    fun saveConfig(context: Context, slotsList: List<Map<String, Any?>>, routingMode: String) {
        val arr = JSONArray()
        for (item in slotsList) {
            arr.put(JSONObject(item))
        }
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit()
            .putString(KEY_ENCRYPTED_PAYLOAD, encryptString(arr.toString()))
            .putString(KEY_ROUTING_MODE, if (routingMode == "round_robin") "round_robin" else "priority")
            .apply()
    }

    fun loadSlots(context: Context): JSONArray {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_ENCRYPTED_PAYLOAD, null) ?: return JSONArray()
        val jsonStr = decryptString(raw)
        return try {
            JSONArray(jsonStr)
        } catch (_: Exception) {
            JSONArray()
        }
    }

    fun resetAllStatuses(context: Context): List<Map<String, Any?>> {
        val arr = loadSlots(context)
        val out = mutableListOf<Map<String, Any?>>()
        val updated = JSONArray()
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            val enabled = obj.optBoolean("enabled", true)
            val key = obj.optString("key", "").trim()
            obj.remove("cooldownUntil")
            obj.put("status", when {
                !enabled -> "disabled"
                key.isEmpty() -> "empty"
                else -> "active"
            })
            updated.put(obj)
            out.add(jsonObjectToMap(obj))
        }
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit().putString(KEY_ENCRYPTED_PAYLOAD, encryptString(updated.toString())).apply()
        return out
    }

    fun callAiWithFailover(
        context: Context,
        prompt: String,
        incomingSlots: List<Map<String, Any?>>?,
        incomingRoutingMode: String?
    ): Map<String, Any?> {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val routingMode = incomingRoutingMode ?: (prefs.getString(KEY_ROUTING_MODE, "priority") ?: "priority")

        val workingArr = if (!incomingSlots.isNullOrEmpty()) {
            JSONArray().apply { incomingSlots.forEach { put(JSONObject(it)) } }
        } else {
            loadSlots(context)
        }

        val now = System.currentTimeMillis()
        val activeIndices = mutableListOf<Int>()

        for (i in 0 until workingArr.length()) {
            val obj = workingArr.optJSONObject(i) ?: continue
            val enabled = obj.optBoolean("enabled", true)
            val key = obj.optString("key", "").trim()
            var status = obj.optString("status", if (key.isNotEmpty()) "active" else "empty")
            val cooldownUntil = obj.optLong("cooldownUntil", 0L)

            if (!enabled) {
                obj.put("status", "disabled")
                continue
            }
            if (key.isEmpty()) {
                obj.put("status", "empty")
                continue
            }
            if ((status == "cooldown" || status == "expired") && cooldownUntil > 0L && now >= cooldownUntil) {
                status = "active"
                obj.put("status", "active")
                obj.remove("cooldownUntil")
            }
            if (status == "active") {
                activeIndices.add(i)
            }
        }

        activeIndices.sortWith(compareBy(
            { workingArr.optJSONObject(it)?.optInt("priority", 99) ?: 99 },
            { workingArr.optJSONObject(it)?.optInt("slot", 99) ?: 99 }
        ))

        val orderedIndices = if (routingMode == "round_robin" && activeIndices.size > 1) {
            val cursor = prefs.getInt(KEY_RR_CURSOR, 0)
            val offset = cursor % activeIndices.size
            prefs.edit().putInt(KEY_RR_CURSOR, (cursor + 1) % activeIndices.size).apply()
            activeIndices.drop(offset) + activeIndices.take(offset)
        } else {
            activeIndices
        }

        val failoverLogs = mutableListOf<String>()
        var lastHttpCode = 0
        var hasAuthError = false
        var hasNetworkError = false

        for (idx in orderedIndices) {
            val obj = workingArr.getJSONObject(idx)
            val slotNum = obj.optInt("slot", idx + 1)
            val provider = obj.optString("provider", "gemini")
            val name = obj.optString("name", provider)
            val apiKey = obj.optString("key", "").trim()
            val customUrl = obj.optString("customUrl", "").trim()
            val model = obj.optString("model", "").trim()

            val callRes = invokeSingleProvider(provider, apiKey, prompt, customUrl, model)
            if (callRes.ok && callRes.reply.isNotEmpty()) {
                saveJsonArray(context, workingArr, routingMode)
                if (failoverLogs.isNotEmpty()) {
                    failoverLogs.add("-> Đã chuyển sang Slot #$slotNum ($name)")
                }
                return mapOf(
                    "ok" to true,
                    "reply" to callRes.reply,
                    "usedSlotNumber" to slotNum,
                    "usedProviderName" to name,
                    "failoverLog" to failoverLogs.joinToString(" "),
                    "allExhausted" to false,
                    "lastHttpCode" to callRes.httpCode,
                    "isAuthError" to false,
                    "isNetworkError" to false,
                    "slots" to jsonArrayToList(workingArr)
                )
            }

            lastHttpCode = callRes.httpCode
            if (callRes.httpCode == 0) {
                hasNetworkError = true
                failoverLogs.add("#$slotNum ($name) mất kết nối mạng.")
            } else if (callRes.httpCode == 429 || callRes.httpCode == 402) {
                obj.put("status", "cooldown")
                obj.put("cooldownUntil", System.currentTimeMillis() + COOLDOWN_MS)
                failoverLogs.add("#$slotNum ($name) hết lượt (${callRes.httpCode}) -> Cooldown 30p.")
            } else if (callRes.httpCode == 401 || callRes.httpCode == 403 || callRes.httpCode == 400) {
                hasAuthError = true
                obj.put("status", "error")
                failoverLogs.add("#$slotNum ($name) API Key sai/hết hạn (${callRes.httpCode}).")
            } else {
                failoverLogs.add("#$slotNum ($name) lỗi HTTP ${callRes.httpCode}.")
            }
        }

        saveJsonArray(context, workingArr, routingMode)
        val hasAnyKey = (0 until workingArr.length()).any {
            val o = workingArr.optJSONObject(it)
            o != null && o.optBoolean("enabled", true) && o.optString("key", "").trim().isNotEmpty()
        }
        val notice = when {
            hasAuthError -> "API Key sai, bấm để đổi Key"
            hasNetworkError && !hasAuthError -> "Không kết nối được tới máy chủ AI. Kiểm tra mạng rồi thử lại nhé."
            hasAnyKey -> "Các nguồn API Key hiện đang bận hoặc hết hạn mức. Kiểm tra kho Key trong Cài đặt nhé!"
            else -> "Chưa có API Key hoạt động. Anh hãy vào Tab Cài đặt > Kho Key Miễn Phí để thêm ít nhất 1 Key!"
        }

        return mapOf(
            "ok" to false,
            "reply" to notice,
            "failoverLog" to failoverLogs.joinToString(" "),
            "allExhausted" to hasAnyKey,
            "lastHttpCode" to lastHttpCode,
            "isAuthError" to hasAuthError,
            "isNetworkError" to (hasNetworkError && !hasAuthError),
            "slots" to jsonArrayToList(workingArr)
        )
    }

    fun checkSingleKey(slotMap: Map<String, Any?>): Map<String, Any?> {
        val provider = (slotMap["provider"] as? String) ?: "gemini"
        val apiKey = ((slotMap["key"] as? String) ?: "").trim()
        val customUrl = ((slotMap["customUrl"] as? String) ?: "").trim()
        if (apiKey.isEmpty()) {
            return mapOf("ok" to false, "status" to "empty", "message" to "Chưa nhập Key")
        }

        return try {
            val urlStr: String
            val headers = mutableMapOf<String, String>()
            when (provider) {
                "gemini" -> {
                    urlStr = "https://generativelanguage.googleapis.com/v1beta/models?key=${URLEncoder.encode(apiKey, "UTF-8")}"
                }
                "openai" -> {
                    urlStr = "https://api.openai.com/v1/models"
                    headers["Authorization"] = "Bearer $apiKey"
                }
                "deepseek" -> {
                    urlStr = "https://api.deepseek.com/models"
                    headers["Authorization"] = "Bearer $apiKey"
                }
                "anthropic" -> {
                    urlStr = "https://api.anthropic.com/v1/models"
                    headers["x-api-key"] = apiKey
                    headers["anthropic-version"] = "2023-06-01"
                }
                "groq" -> {
                    urlStr = "https://api.groq.com/openai/v1/models"
                    headers["Authorization"] = "Bearer $apiKey"
                }
                "openrouter" -> {
                    urlStr = "https://openrouter.ai/api/v1/auth/key"
                    headers["Authorization"] = "Bearer $apiKey"
                }
                "huggingface" -> {
                    urlStr = "https://huggingface.co/api/whoami-v2"
                    headers["Authorization"] = "Bearer $apiKey"
                }
                "cohere" -> {
                    urlStr = "https://api.cohere.com/v1/models"
                    headers["Authorization"] = "Bearer $apiKey"
                }
                "mistral" -> {
                    urlStr = "https://api.mistral.ai/v1/models"
                    headers["Authorization"] = "Bearer $apiKey"
                }
                "together" -> {
                    urlStr = "https://api.together.xyz/v1/models"
                    headers["Authorization"] = "Bearer $apiKey"
                }
                "custom" -> {
                    if (!customUrl.startsWith("http")) {
                        return mapOf("ok" to false, "status" to "error", "message" to "Custom URL không hợp lệ")
                    }
                    urlStr = customUrl.replace(Regex("/chat/completions/?$"), "/models")
                    headers["Authorization"] = "Bearer $apiKey"
                }
                else -> {
                    return mapOf("ok" to false, "status" to "error", "message" to "Provider không hợp lệ")
                }
            }

            val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 8000
                readTimeout = 8000
                headers.forEach { (k, v) -> setRequestProperty(k, v) }
            }
            val code = conn.responseCode
            conn.disconnect()
            when {
                code in 200..299 -> mapOf("ok" to true, "status" to "active", "message" to "Key dùng được")
                code == 429 || code == 402 -> mapOf("ok" to false, "status" to "cooldown", "message" to "Key đang hết hạn mức ($code)")
                else -> mapOf("ok" to false, "status" to "error", "message" to "Key sai / hết hạn ($code)")
            }
        } catch (_: Exception) {
            mapOf("ok" to false, "status" to "error", "message" to "Lỗi kết nối khi kiểm tra Key")
        }
    }

    private data class ProviderCallResult(val ok: Boolean, val httpCode: Int, val reply: String)

    private fun invokeSingleProvider(
        provider: String,
        apiKey: String,
        prompt: String,
        customUrl: String,
        model: String
    ): ProviderCallResult {
        val systemPrompt = "Bạn là trợ lý giọng nói tiếng Việt thân thiện cho anh Lương. Trả lời ngắn gọn, tự nhiên để đọc thành tiếng. Chỉ là trợ lý cá nhân (không nhắc tới tạo đơn/chốt đơn bán hàng, không xuất chữ giữ chỗ như \"[số phút]\")."
        return try {
            when (provider) {
                "gemini" -> {
                    val targetModel = model.ifEmpty { "gemini-2.5-flash" }
                    val url = "https://generativelanguage.googleapis.com/v1beta/models/$targetModel:generateContent?key=${URLEncoder.encode(apiKey, "UTF-8")}"
                    val payload = JSONObject().apply {
                        put("contents", JSONArray().put(JSONObject().apply {
                            put("parts", JSONArray().put(JSONObject().put("text", "$systemPrompt\nCâu hỏi: $prompt")))
                        }))
                    }
                    val (code, body) = postJson(url, payload.toString(), emptyMap())
                    if (code in 200..299) {
                        val text = JSONObject(body)
                            .optJSONArray("candidates")
                            ?.optJSONObject(0)
                            ?.optJSONObject("content")
                            ?.optJSONArray("parts")
                            ?.optJSONObject(0)
                            ?.optString("text", "") ?: ""
                        ProviderCallResult(text.isNotEmpty(), code, text)
                    } else {
                        ProviderCallResult(false, code, "")
                    }
                }
                "anthropic" -> {
                    val targetModel = model.ifEmpty { "claude-3-5-haiku-latest" }
                    val payload = JSONObject().apply {
                        put("model", targetModel)
                        put("max_tokens", 512)
                        put("system", systemPrompt)
                        put("messages", JSONArray().put(JSONObject().apply {
                            put("role", "user")
                            put("content", prompt)
                        }))
                    }
                    val headers = mapOf("x-api-key" to apiKey, "anthropic-version" to "2023-06-01")
                    val (code, body) = postJson("https://api.anthropic.com/v1/messages", payload.toString(), headers)
                    if (code in 200..299) {
                        val text = JSONObject(body).optJSONArray("content")?.optJSONObject(0)?.optString("text", "") ?: ""
                        ProviderCallResult(text.isNotEmpty(), code, text)
                    } else {
                        ProviderCallResult(false, code, "")
                    }
                }
                "cohere" -> {
                    val targetModel = model.ifEmpty { "command-r-08-2024" }
                    val payload = JSONObject().apply {
                        put("model", targetModel)
                        put("messages", JSONArray().apply {
                            put(JSONObject().put("role", "system").put("content", systemPrompt))
                            put(JSONObject().put("role", "user").put("content", prompt))
                        })
                    }
                    val (code, body) = postJson("https://api.cohere.com/v2/chat", payload.toString(), mapOf("Authorization" to "Bearer $apiKey"))
                    if (code in 200..299) {
                        val json = JSONObject(body)
                        val text = json.optJSONObject("message")?.optJSONArray("content")?.optJSONObject(0)?.optString("text", "")
                            ?: json.optString("text", "")
                        ProviderCallResult(text.isNotEmpty(), code, text)
                    } else {
                        ProviderCallResult(false, code, "")
                    }
                }
                else -> {
                    val (url, defaultModel) = when (provider) {
                        "openai" -> "https://api.openai.com/v1/chat/completions" to "gpt-4o-mini"
                        "groq" -> "https://api.groq.com/openai/v1/chat/completions" to "llama-3.3-70b-versatile"
                        "openrouter" -> "https://openrouter.ai/api/v1/chat/completions" to "meta-llama/llama-3.2-3b-instruct:free"
                        "deepseek" -> "https://api.deepseek.com/chat/completions" to "deepseek-chat"
                        "mistral" -> "https://api.mistral.ai/v1/chat/completions" to "mistral-small-latest"
                        "together" -> "https://api.together.xyz/v1/chat/completions" to "meta-llama/Llama-3.3-70B-Instruct-Turbo"
                        "huggingface" -> "https://router.huggingface.co/v1/chat/completions" to "Qwen/Qwen2.5-7B-Instruct"
                        "custom" -> customUrl to "gpt-4o-mini"
                        else -> "" to ""
                    }
                    if (!url.startsWith("http")) return ProviderCallResult(false, 400, "")
                    val targetModel = model.ifEmpty { defaultModel }
                    val payload = JSONObject().apply {
                        put("model", targetModel)
                        put("temperature", 0.7)
                        put("messages", JSONArray().apply {
                            put(JSONObject().put("role", "system").put("content", systemPrompt))
                            put(JSONObject().put("role", "user").put("content", prompt))
                        })
                    }
                    val headers = mutableMapOf("Authorization" to "Bearer $apiKey")
                    if (provider == "openrouter") {
                        headers["HTTP-Referer"] = "https://trolyliquid3d.app"
                        headers["X-Title"] = "Tro Ly Liquid 3D"
                    }
                    val (code, body) = postJson(url, payload.toString(), headers)
                    if (code in 200..299) {
                        val text = JSONObject(body)
                            .optJSONArray("choices")
                            ?.optJSONObject(0)
                            ?.optJSONObject("message")
                            ?.optString("content", "") ?: ""
                        ProviderCallResult(text.isNotEmpty(), code, text)
                    } else {
                        ProviderCallResult(false, code, "")
                    }
                }
            }
        } catch (_: IOException) {
            ProviderCallResult(false, 0, "")
        } catch (_: Exception) {
            ProviderCallResult(false, 500, "")
        }
    }

    private fun postJson(urlStr: String, body: String, headers: Map<String, String>): Pair<Int, String> {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 10000
            readTimeout = 12000
            setRequestProperty("Content-Type", "application/json; charset=UTF-8")
            headers.forEach { (k, v) -> setRequestProperty(k, v) }
        }
        OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(body) }
        val code = conn.responseCode
        val stream = if (code in 200..299) conn.inputStream else conn.errorStream
        val text = stream?.let { BufferedReader(InputStreamReader(it, Charsets.UTF_8)).readText() } ?: ""
        conn.disconnect()
        return code to text
    }

    private fun saveJsonArray(context: Context, arr: JSONArray, routingMode: String) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit()
            .putString(KEY_ENCRYPTED_PAYLOAD, encryptString(arr.toString()))
            .putString(KEY_ROUTING_MODE, routingMode)
            .apply()
    }

    private fun jsonArrayToList(arr: JSONArray): List<Map<String, Any?>> {
        val list = mutableListOf<Map<String, Any?>>()
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            list.add(jsonObjectToMap(obj))
        }
        return list
    }

    private fun jsonObjectToMap(obj: JSONObject): Map<String, Any?> {
        val map = mutableMapOf<String, Any?>()
        val keys = obj.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            val v = obj.opt(k)
            if (v != JSONObject.NULL) {
                map[k] = v
            }
        }
        return map
    }
}
