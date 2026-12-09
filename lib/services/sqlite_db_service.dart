import 'dart:convert';
import 'package:flutter/services.dart';
import 'package:path/path.dart';
import 'package:sqflite/sqflite.dart';
import '../models/app_models.dart';

class SqliteDbService {
  static final SqliteDbService instance = SqliteDbService._();
  SqliteDbService._();

  Database? _db;

  Future<Database> get database async {
    if (_db != null) return _db!;
    _db = await _initDb();
    return _db!;
  }

  Future<Database> _initDb() async {
    final dbPath = await getDatabasesPath();
    final path = join(dbPath, 'troly_liquid_3d.db');

    return openDatabase(
      path,
      version: 2,
      onCreate: (db, version) async {
        await db.execute('''
          CREATE TABLE history_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            category TEXT NOT NULL,
            title TEXT NOT NULL,
            content TEXT NOT NULL,
            source_app TEXT,
            timestamp INTEGER NOT NULL
          )
        ''');
        await db.execute('''
          CREATE TABLE weather_cache (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            district TEXT NOT NULL,
            iso_time TEXT NOT NULL,
            temp_c REAL NOT NULL,
            rain_prob INTEGER NOT NULL,
            precip_mm REAL NOT NULL,
            wind_kmh REAL NOT NULL
          )
        ''');
        await db.execute('''
          CREATE TABLE wiki_offline (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            keywords TEXT NOT NULL,
            summary TEXT NOT NULL
          )
        ''');
        await db.execute('''
          CREATE TABLE osm_pois (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            category TEXT NOT NULL,
            district TEXT NOT NULL,
            address TEXT NOT NULL,
            lat REAL NOT NULL,
            lng REAL NOT NULL,
            note TEXT NOT NULL
          )
        ''');
      },
    );
  }

  Future<void> seedOfflineDatasetsIfNeeded() async {
    final db = await database;

    final wikiCount = Sqflite.firstIntValue(
          await db.rawQuery('SELECT COUNT(*) FROM wiki_offline'),
        ) ??
        0;
    if (wikiCount == 0) {
      final raw = await rootBundle.loadString('assets/data/vietnamese_wiki_mini.json');
      final list = jsonDecode(raw) as List<dynamic>;
      final batch = db.batch();
      for (final item in list) {
        batch.insert('wiki_offline', {
          'title': item['title'],
          'keywords': item['keywords'],
          'summary': item['summary'],
        });
      }
      await batch.commit(noResult: true);
    }

    final poiCount = Sqflite.firstIntValue(
          await db.rawQuery('SELECT COUNT(*) FROM osm_pois'),
        ) ??
        0;
    if (poiCount == 0) {
      final raw = await rootBundle.loadString('assets/data/saigon_fishing_poi.json');
      final list = jsonDecode(raw) as List<dynamic>;
      final batch = db.batch();
      for (final item in list) {
        batch.insert('osm_pois', {
          'name': item['name'],
          'category': item['category'],
          'district': item['district'],
          'address': item['address'],
          'lat': item['lat'],
          'lng': item['lng'],
          'note': item['note'],
        });
      }
      await batch.commit(noResult: true);
    }
  }

  Future<int> insertHistory(HistoryRecord record) async {
    final db = await database;
    return db.insert('history_logs', record.toMap());
  }

  Future<List<HistoryRecord>> getHistory({String query = '', String category = 'all'}) async {
    final db = await database;
    final whereParts = <String>[];
    final args = <dynamic>[];

    if (category != 'all') {
      whereParts.add('category = ?');
      args.add(category);
    }
    if (query.trim().isNotEmpty) {
      whereParts.add('(title LIKE ? OR content LIKE ? OR source_app LIKE ?)');
      final q = '%${query.trim()}%';
      args.addAll([q, q, q]);
    }

    final rows = await db.query(
      'history_logs',
      where: whereParts.isEmpty ? null : whereParts.join(' AND '),
      whereArgs: args.isEmpty ? null : args,
      orderBy: 'timestamp DESC',
      limit: 300,
    );
    return rows.map(HistoryRecord.fromMap).toList();
  }

  Future<void> deleteHistoryItem(int id) async {
    final db = await database;
    await db.delete('history_logs', where: 'id = ?', whereArgs: [id]);
  }

  Future<void> clearHistory() async {
    final db = await database;
    await db.delete('history_logs');
  }

  Future<void> saveWeatherCache(String district, List<HourlyWeatherPoint> points) async {
    final db = await database;
    await db.delete('weather_cache');
    final batch = db.batch();
    for (final pt in points) {
      final map = pt.toMap();
      map['district'] = district;
      batch.insert('weather_cache', map);
    }
    await batch.commit(noResult: true);
  }

  Future<List<HourlyWeatherPoint>> getCachedWeather() async {
    final db = await database;
    final rows = await db.query('weather_cache', orderBy: 'iso_time ASC');
    return rows.map(HourlyWeatherPoint.fromMap).toList();
  }

  Future<String?> searchOfflineKnowledge(String query) async {
    final db = await database;
    final terms = query
        .toLowerCase()
        .split(RegExp(r'\s+'))
        .where((t) => t.length >= 2)
        .toList();
    if (terms.isEmpty) return null;

    final wikis = await db.query('wiki_offline');
    int bestWikiScore = 0;
    String? bestWiki;
    for (final row in wikis) {
      final hay = '${row['title']} ${row['keywords']} ${row['summary']}'.toLowerCase();
      int score = 0;
      for (final t in terms) {
        if (hay.contains(t)) score += 2;
      }
      if (score > bestWikiScore) {
        bestWikiScore = score;
        bestWiki = '${row['title']}: ${row['summary']}';
      }
    }
    return bestWikiScore >= 2 ? bestWiki : null;
  }

  Future<List<OsmPoi>> searchPois({String query = '', String? category}) async {
    final db = await database;
    final whereParts = <String>[];
    final args = <dynamic>[];
    if (category != null && category.isNotEmpty) {
      whereParts.add('category = ?');
      args.add(category);
    }
    if (query.trim().isNotEmpty) {
      final q = '%${query.trim()}%';
      whereParts.add('(name LIKE ? OR district LIKE ? OR address LIKE ? OR note LIKE ?)');
      args.addAll([q, q, q, q]);
    }
    final rows = await db.query(
      'osm_pois',
      where: whereParts.isEmpty ? null : whereParts.join(' AND '),
      whereArgs: args.isEmpty ? null : args,
    );
    return rows.map(OsmPoi.fromMap).toList();
  }
}
