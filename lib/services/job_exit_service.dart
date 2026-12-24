import 'package:cloud_functions/cloud_functions.dart';

class JobExitService {
  static final FirebaseFunctions _functions = FirebaseFunctions.instanceFor(
    region: 'africa-south1',
  );

  /// Employer cancels or hired worker withdraws, before check-in. Escrow is refunded server-side.
  static Future<Map<String, dynamic>> cancelHiredJob(String jobId) async {
    try {
      final result = await _functions.httpsCallable('cancelHiredJob').call({
        'jobId': jobId,
      });
      return Map<String, dynamic>.from(result.data as Map);
    } on FirebaseFunctionsException catch (error) {
      throw StateError(error.message ?? 'Unable to complete this action.');
    }
  }
}
