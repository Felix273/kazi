import 'package:flutter_test/flutter_test.dart';
import 'package:kazi/services/notification_service.dart';

void main() {
  String route(String type, String role, [String? jobId]) =>
      notificationRoute({'type': type, 'jobId': ?jobId}, role: role);

  test('employers and workers land on their own screens', () {
    expect(route('checkin', 'employer', 'j1'), '/employer/job/j1');
    expect(route('KAZI_HIRED', 'jobseeker', 'j1'), '/jobseeker/applications');
    expect(route('KAZI_NEW_JOB', 'jobseeker', 'j1'), '/jobseeker/job/j1');
    expect(route('KAZI_PAYMENT', 'employer', 'j1'), '/employer/wallet');
    expect(route('KAZI_PAYMENT', 'jobseeker'), '/jobseeker/wallet');
  });

  test('anything without a job opens the home screen', () {
    expect(route('admin_message', 'employer'), '/employer/home');
    expect(route('admin_message', 'jobseeker'), '/jobseeker/home');
  });
}
