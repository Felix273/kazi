import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter/material.dart';

import '../../services/job_location_service.dart';
import '../../widgets/map_picker_widget.dart';

/// Lets the employer pin the exact job location. Pops with the chosen point.
class JobPinScreen extends StatelessWidget {
  const JobPinScreen({super.key, required this.start, required this.hasPin});

  final GeoPoint start;

  /// Whether [start] is an existing pin rather than the neighborhood's centre.
  final bool hasPin;

  static Future<GeoPoint?> open(
    BuildContext context, {
    required GeoPoint neighborhoodCentre,
    GeoPoint? pin,
  }) {
    return Navigator.of(context).push<GeoPoint>(
      MaterialPageRoute(
        builder: (_) =>
            JobPinScreen(start: pin ?? neighborhoodCentre, hasPin: pin != null),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Exact job location')),
      body: MapPickerWidget(
        initialLatitude: start.latitude,
        initialLongitude: start.longitude,
        onLocationSelected: (latitude, longitude, _) {
          final chosen = GeoPoint(latitude, longitude);
          if (!hasPin && !JobLocationService.wasMoved(start, chosen)) {
            ScaffoldMessenger.of(context).showSnackBar(
              const SnackBar(
                content: Text('Move the map to the exact place first.'),
              ),
            );
            return;
          }
          Navigator.pop(context, chosen);
        },
      ),
    );
  }
}
