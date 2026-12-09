class InstalledAppInfo {
  final String packageName;
  final String appName;
  final String iconBase64;
  bool selected;

  InstalledAppInfo({
    required this.packageName,
    required this.appName,
    required this.iconBase64,
    this.selected = false,
  });
}

class HistoryRecord {
  final int? id;
  final String category; // 'notification' | 'command' | 'chat'
  final String title;
  final String content;
  final String? sourceApp;
  final int timestamp;

  HistoryRecord({
    this.id,
    required this.category,
    required this.title,
    required this.content,
    this.sourceApp,
    required this.timestamp,
  });

  Map<String, dynamic> toMap() => {
        'id': id,
        'category': category,
        'title': title,
        'content': content,
        'source_app': sourceApp,
        'timestamp': timestamp,
      };

  factory HistoryRecord.fromMap(Map<String, dynamic> map) => HistoryRecord(
        id: map['id'] as int?,
        category: map['category'] as String,
        title: map['title'] as String,
        content: map['content'] as String,
        sourceApp: map['source_app'] as String?,
        timestamp: map['timestamp'] as int,
      );
}

class OsmPoi {
  final int? id;
  final String name;
  final String category;
  final String district;
  final String address;
  final double lat;
  final double lng;
  final String note;

  OsmPoi({
    this.id,
    required this.name,
    required this.category,
    required this.district,
    required this.address,
    required this.lat,
    required this.lng,
    required this.note,
  });

  factory OsmPoi.fromMap(Map<String, dynamic> map) => OsmPoi(
        id: map['id'] as int?,
        name: map['name'] as String,
        category: map['category'] as String,
        district: map['district'] as String,
        address: map['address'] as String,
        lat: (map['lat'] as num).toDouble(),
        lng: (map['lng'] as num).toDouble(),
        note: map['note'] as String,
      );
}

class HourlyWeatherPoint {
  final String isoTime;
  final double tempC;
  final int rainProbability;
  final double precipitationMm;
  final double windKmh;

  HourlyWeatherPoint({
    required this.isoTime,
    required this.tempC,
    required this.rainProbability,
    required this.precipitationMm,
    required this.windKmh,
  });

  Map<String, dynamic> toMap() => {
        'iso_time': isoTime,
        'temp_c': tempC,
        'rain_prob': rainProbability,
        'precip_mm': precipitationMm,
        'wind_kmh': windKmh,
      };

  factory HourlyWeatherPoint.fromMap(Map<String, dynamic> map) =>
      HourlyWeatherPoint(
        isoTime: map['iso_time'] as String,
        tempC: (map['temp_c'] as num).toDouble(),
        rainProbability: map['rain_prob'] as int,
        precipitationMm: (map['precip_mm'] as num).toDouble(),
        windKmh: (map['wind_kmh'] as num).toDouble(),
      );
}
