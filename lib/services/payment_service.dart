import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:cloud_functions/cloud_functions.dart';

class PaymentService {
  static final FirebaseFirestore _firestore = FirebaseFirestore.instance;
  static final FirebaseFunctions _functions = FirebaseFunctions.instanceFor(
    region: 'africa-south1',
  );

  static Future<Map<String, dynamic>> hireApplicant({
    required String jobId,
    required String applicationId,
    required String workerId,
    required String phone,
  }) async {
    try {
      final result = await _functions.httpsCallable('initiateSTKPush').call({
        'jobId': jobId,
        'applicationId': applicationId,
        'workerId': workerId,
        'phone': phone,
      });
      return Map<String, dynamic>.from(result.data as Map);
    } on FirebaseFunctionsException catch (error) {
      throw StateError(error.message ?? 'Unable to start M-Pesa payment.');
    }
  }

  /// Asks the server to confirm a hire payment with M-Pesa and returns the
  /// payment's current status.
  static Future<String> checkHirePayment(String transactionId) async {
    final result = await _functions.httpsCallable('checkHirePayment').call({
      'transactionId': transactionId,
    });
    return (result.data as Map)['status'] as String? ?? 'pending';
  }

  /// Waits for the employer to approve the M-Pesa prompt. Returns the final
  /// status, or `pending` when M-Pesa has not answered within [timeout].
  static Future<String> waitForHirePayment(
    String transactionId, {
    Future<String> Function(String transactionId) check = checkHirePayment,
    Duration interval = const Duration(seconds: 8),
    Duration timeout = const Duration(minutes: 2),
  }) async {
    final stopwatch = Stopwatch()..start();
    while (stopwatch.elapsed < timeout) {
      await Future<void>.delayed(interval);
      try {
        final status = await check(transactionId);
        if (status != 'pending') return status;
      } catch (_) {
        // A dropped connection says nothing about the payment, so keep waiting.
      }
    }
    return 'pending';
  }

  static Future<Map<String, dynamic>> initiateB2CPayout({
    required double amount,
    required String phone,
  }) async {
    try {
      final result = await _functions.httpsCallable('initiateB2CPayout').call({
        'amount': amount,
        'phone': phone,
      });
      return Map<String, dynamic>.from(result.data as Map);
    } on FirebaseFunctionsException catch (error) {
      throw StateError(error.message ?? 'Withdrawal failed.');
    }
  }

  static Future<Map<String, dynamic>> processCompletedJob(String jobId) async {
    try {
      final result = await _functions.httpsCallable('processJobPayment').call({
        'jobId': jobId,
      });
      return Map<String, dynamic>.from(result.data as Map);
    } on FirebaseFunctionsException catch (error) {
      throw StateError(error.message ?? 'Unable to process job payment.');
    }
  }

  static Stream<List<Map<String, dynamic>>> getTransactionHistory() {
    final userId = FirebaseAuth.instance.currentUser?.uid;
    if (userId == null) return Stream.value(const []);

    return _firestore
        .collection('transactions')
        .where('userId', isEqualTo: userId)
        .orderBy('createdAt', descending: true)
        .limit(50)
        .snapshots()
        .map(
          (snapshot) => snapshot.docs
              .map((doc) => {'id': doc.id, ...doc.data()})
              .toList(),
        );
  }
}
