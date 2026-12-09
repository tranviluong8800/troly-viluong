package com.troly.liquid3d

object VietnameseSpeechNormalizer {
    private val digits = arrayOf("không", "một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "tám", "chín")

    fun normalizeForSpeech(raw: String): String {
        var text = raw
            .replace(Regex("https?://\\S+"), "")
            .replace(Regex("[*_~`|\\[\\]{}<>\\\\^]+"), " ")
            .replace(Regex("={2,}|-{2,}"), " ")
            .replace("VNĐ", "đồng", ignoreCase = true)
            .replace("VND", "đồng", ignoreCase = true)
            .replace("đ/", "đồng trên ")
            .replace("+", " cộng ")
            .replace("-", " ")

        // Format Vietnamese phone numbers: 0xxxxxxxxx or +84xxxxxxxxx -> grouped with pauses
        text = Regex("""(?<!\d)(0\d{9,10})(?!\d)""").replace(text) { match ->
            formatPhoneRhythmic(match.value)
        }

        // Format large currency numbers like 5.000.000 or 5,000,000 or 1250000
        text = Regex("""\b\d{1,3}(?:[.,]\d{3})+\b|\b\d{4,12}\b""").replace(text) { match ->
            val cleaned = match.value.replace(".", "").replace(",", "")
            val number = cleaned.toLongOrNull()
            if (number != null && number >= 1000L) {
                numberToVietnameseWords(number)
            } else {
                match.value
            }
        }

        return text.replace(Regex("\\s+"), " ").trim()
    }

    fun formatPhoneRhythmic(phone: String): String {
        val clean = phone.filter { it.isDigit() }
        if (clean.length == 10) {
            val g1 = clean.substring(0, 3).map { digits[it.digitToInt()] }.joinToString(" ")
            val g2 = clean.substring(3, 6).map { digits[it.digitToInt()] }.joinToString(" ")
            val g3 = clean.substring(6, 10).map { digits[it.digitToInt()] }.joinToString(" ")
            return "$g1, $g2, $g3"
        }
        return clean.map { digits[it.digitToInt()] }.joinToString(" ")
    }

    fun numberToVietnameseWords(n: Long): String {
        if (n == 0L) return "không"
        val units = arrayOf("", "nghìn", "triệu", "tỷ", "nghìn tỷ")
        var num = n
        var unitIdx = 0
        val parts = mutableListOf<String>()

        while (num > 0 && unitIdx < units.size) {
            val block = (num % 1000).toInt()
            if (block > 0) {
                val showZeroHundreds = num >= 1000
                val blockWords = readThreeDigits(block, showZeroHundreds)
                val unit = units[unitIdx]
                parts.add(0, if (unit.isNotEmpty()) "$blockWords $unit" else blockWords)
            }
            num /= 1000
            unitIdx++
        }
        return parts.joinToString(" ").replace(Regex("\\s+"), " ").trim()
    }

    private fun readThreeDigits(block: Int, readZeroHundreds: Boolean): String {
        val hundreds = block / 100
        val tens = (block % 100) / 10
        val ones = block % 10
        val sb = StringBuilder()

        if (hundreds > 0 || readZeroHundreds) {
            sb.append(digits[hundreds]).append(" trăm ")
        }
        when {
            tens > 1 -> {
                sb.append(digits[tens]).append(" mươi ")
                when (ones) {
                    1 -> sb.append("mốt")
                    4 -> sb.append("tư")
                    5 -> sb.append("lăm")
                    in 2..9 -> sb.append(digits[ones])
                }
            }
            tens == 1 -> {
                sb.append("mười ")
                when (ones) {
                    5 -> sb.append("lăm")
                    in 1..9 -> sb.append(digits[ones])
                }
            }
            tens == 0 && ones > 0 -> {
                if (hundreds > 0 || readZeroHundreds) {
                    sb.append("lẻ ")
                }
                sb.append(digits[ones])
            }
        }
        return sb.toString().trim()
    }
}
