import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:geolocator/geolocator.dart';

/// The exact place of a job. Jobs themselves are visible to every signed-in
/// user and only carry the neighborhood, so the pin lives in its own document
/// that only the employer, the hired worker and admins can read.
class JobLocationService {
  static DocumentReference<Map<String, dynamic>> reference(
    String jobId, {
    FirebaseFirestore? firestore,
  }) => (firestore ?? FirebaseFirestore.instance)
      .collection('jobLocations')
      .doc(jobId);

  static Map<String, dynamic> toMap(GeoPoint location) => {
    'location': location,
    'updatedAt': FieldValue.serverTimestamp(),
  };

  static Future<void> save(
    String jobId,
    GeoPoint location, {
    FirebaseFirestore? firestore,
  }) => reference(jobId, firestore: firestore).set(toMap(location));

  static Future<GeoPoint?> get(
    String jobId, {
    FirebaseFirestore? firestore,
  }) async {
    final document = await reference(jobId, firestore: firestore).get();
    return document.data()?['location'] as GeoPoint?;
  }

  static Stream<GeoPoint?> watch(
    String jobId, {
    FirebaseFirestore? firestore,
  }) => reference(
    jobId,
    firestore: firestore,
  ).snapshots().map((document) => document.data()?['location'] as GeoPoint?);

  /// False while the pin still sits on the neighborhood's centre, which means
  /// the employer has not chosen a real place yet.
  static bool wasMoved(GeoPoint start, GeoPoint chosen) =>
      Geolocator.distanceBetween(
        start.latitude,
        start.longitude,
        chosen.latitude,
        chosen.longitude,
      ) >
      10;
}
