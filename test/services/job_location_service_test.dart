import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:fake_cloud_firestore/fake_cloud_firestore.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kazi/services/job_location_service.dart';

void main() {
  const centre = GeoPoint(-1.3167, 36.7167);

  test('the pin is stored outside the job document', () async {
    final firestore = FakeFirebaseFirestore();
    expect(await JobLocationService.get('job1', firestore: firestore), isNull);

    await JobLocationService.save('job1', centre, firestore: firestore);

    expect(await JobLocationService.get('job1', firestore: firestore), centre);
    final stored = await firestore.collection('jobLocations').doc('job1').get();
    // The security rules accept exactly these fields.
    expect(stored.data()!.keys, unorderedEquals(['location', 'updatedAt']));
  });

  test('an untouched neighborhood centre does not count as a pin', () {
    expect(JobLocationService.wasMoved(centre, centre), isFalse);
    expect(
      JobLocationService.wasMoved(centre, const GeoPoint(-1.3177, 36.7167)),
      isTrue,
    );
  });
}
