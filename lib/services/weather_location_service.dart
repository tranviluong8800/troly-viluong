import 'dart:async';
import 'dart:convert';
import 'package:geocoding/geocoding.dart';
import 'package:geolocator/geolocator.dart';
import 'package:http/http.dart' as http;
import '../models/app_models.dart';
import 'native_bridge.dart';
import 'sqlite_db_service.dart';

class WeatherLocationService {
  static final WeatherLocationService instance = WeatherLocationService._();
  WeatherLocationService._();

  String currentDistrict = 'Bình Tân';
  double currentLat = 10.7652;
  double currentLng = 106.6038;
  List<HourlyWeatherPoint> forecast7Days = [];
  String latestSmartAlert = '';
  Timer? _repeatTimer;
  int repeatMinutes = 0; // 0 = off, 15 or 30

  Future<void> syncLocationAndWeather({bool speakAlert = false}) async {
    try {
      LocationPermission perm = await Geolocator.checkPermission();
      if (perm == LocationPermission.denied) {
        perm = await Geolocator.requestPermission();
      }
      if (perm == LocationPermission.whileInUse || perm == LocationPermission.always) {
        final pos = await Geolocator.getCurrentPosition(
          locationSettings: const LocationSettings(accuracy: LocationAccuracy.medium),
        ).timeout(const Duration(seconds: 6));
        currentLat = pos.latitude;
        currentLng = pos.longitude;

        final placemarks = await placemarkFromCoordinates(currentLat, currentLng)
            .timeout(const Duration(seconds: 5));
        if (placemarks.isNotEmpty) {
          final p = placemarks.first;
          final district = (p.subAdministrativeArea ?? p.locality ?? p.administrativeArea ?? 'Bình Tân').trim();
          if (district.isNotEmpty) {
            currentDistrict = district.replaceFirst('Quận ', '').replaceFirst('District ', '');
          }
        }
      }
    } catch (_) {
      // Keep last known Bình Tân coordinates offline
    }

    await fetchOrLoadWeatherCache();
    latestSmartAlert = buildOneHourAheadAlert(userName: 'Lương');
    if (speakAlert && latestSmartAlert.isNotEmpty) {
      await NativeBridge.speakIndependent(latestSmartAlert, normalize: false);
    }
  }

  Future<bool> fetchOrLoadWeatherCache() async {
    try {
      final url = Uri.parse(
        'https://api.open-meteo.com/v1/forecast'
        '?latitude=$currentLat&longitude=$currentLng'
        '&hourly=temperature_2m,precipitation_probability,precipitation,windspeed_10m'
        '&forecast_days=7&timezone=Asia%2FBangkok',
      );
      final res = await http.get(url).timeout(const Duration(seconds: 7));
      if (res.statusCode == 200) {
        final json = jsonDecode(res.body) as Map<String, dynamic>;
        final hourly = json['hourly'] as Map<String, dynamic>;
        final times = (hourly['time'] as List).cast<String>();
        final temps = (hourly['temperature_2m'] as List).cast<num>();
        final probs = (hourly['precipitation_probability'] as List).cast<num>();
        final precips = (hourly['precipitation'] as List).cast<num>();
        final winds = (hourly['windspeed_10m'] as List).cast<num>();

        final points = <HourlyWeatherPoint>[];
        for (int i = 0; i < times.length; i++) {
          points.add(HourlyWeatherPoint(
            isoTime: times[i],
            tempC: temps[i].toDouble(),
            rainProbability: probs[i].toInt(),
            precipitationMm: precips[i].toDouble(),
            windKmh: winds[i].toDouble(),
          ));
        }
        forecast7Days = points;
        await SqliteDbService.instance.saveWeatherCache(currentDistrict, points);
        return true;
      }
    } catch (_) {
      // Offline fallback: read 7-day cached weather from SQLite
    }

    forecast7Days = await SqliteDbService.instance.getCachedWeather();
    return false;
  }

  String buildOneHourAheadAlert({String userName = 'Lương'}) {
    final now = DateTime.now();
    final target = now.add(const Duration(hours: 1));
    HourlyWeatherPoint? nextHour;

    for (final pt in forecast7Days) {
      final dt = DateTime.tryParse(pt.isoTime);
      if (dt != null && dt.isAfter(now) && dt.difference(target).inMinutes.abs() <= 65) {
        nextHour = pt;
        break;
      }
    }

    if (nextHour == null && forecast7Days.isNotEmpty) {
      nextHour = forecast7Days.first;
    }

    if (nextHour == null) {
      return '$userName ơi, hiện tại chưa có dữ liệu thời tiết tải về cho khu vực $currentDistrict. Anh nhớ bật mạng 1 lần để em lưu dự báo 7 ngày nhé.';
    }

    final hourOfDay = target.hour;
    final eveningTip = hourOfDay >= 17 ? 'trời tối đường trơn dễ kẹt xe, ' : '';

    if (nextHour.precipitationMm >= 4.0 || nextHour.rainProbability >= 70) {
      return '$userName ơi sau 1 giờ sẽ có mưa to ở $currentDistrict, ${eveningTip}anh nhớ về nhà sớm nhé, nếu ra đường nhớ mang theo áo mưa và bọc kỹ điện thoại nha.';
    }
    if (nextHour.precipitationMm >= 0.6 || nextHour.rainProbability >= 45) {
      return '$userName ơi khoảng 1 tiếng nữa ở $currentDistrict có khả năng mưa rào nhẹ (${nextHour.rainProbability}%), anh chuẩn bị áo mưa sẵn khi chạy xe nhé.';
    }
    if (nextHour.tempC >= 35.0) {
      return '$userName ơi sau 1 giờ ở $currentDistrict trời nắng gắt ${nextHour.tempC.toStringAsFixed(0)} độ, anh nhớ uống đủ nước và mặc áo khoác chống nắng nhé.';
    }
    if (nextHour.windKmh >= 28.0) {
      return '$userName ơi khoảng 1 tiếng nữa $currentDistrict có gió mạnh ${nextHour.windKmh.toStringAsFixed(0)} km/h, anh chú ý an toàn khi di chuyển nhé.';
    }
    return '$userName ơi thời tiết sau 1 giờ ở $currentDistrict khá dịu mát, nhiệt độ khoảng ${nextHour.tempC.toStringAsFixed(0)} độ, anh yên tâm làm việc nhé.';
  }

  void setRepeatInterval(int minutes, {String userName = 'Lương'}) {
    _repeatTimer?.cancel();
    repeatMinutes = minutes;
    if (minutes <= 0) return;

    _repeatTimer = Timer.periodic(Duration(minutes: minutes), (_) async {
      final msg = buildOneHourAheadAlert(userName: userName);
      latestSmartAlert = msg;
      await NativeBridge.speakIndependent(msg, normalize: false);
    });
  }
}
