'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Briefcase,
  Users,
  AlertTriangle,
  ShieldCheck,
  TrendingUp,
  CheckCircle,
  ArrowUpRight,
} from 'lucide-react';
import { collection, getCountFromServer, getDocs, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';

interface DashboardMetrics {
  activeJobs: number;
  pendingVerifications: number;
  openDisputes: number;
  escrowVolume: number;
}

const defaultMetrics: DashboardMetrics = {
  activeJobs: 0,
  pendingVerifications: 0,
  openDisputes: 0,
  escrowVolume: 0,
};

const formatCurrency = (value: number) =>
  new Intl.NumberFormat('en-KE', {
    style: 'currency',
    currency: 'KES',
    maximumFractionDigits: 0,
  }).format(value);

export default function DashboardOverview() {
  const [metrics, setMetrics] = useState<DashboardMetrics>(defaultMetrics);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    const loadMetrics = async () => {
      try {
        const [jobSnapshot, disputeSnapshot, verificationSnapshot, transactionSnapshot] =
          await Promise.all([
            getCountFromServer(query(collection(db, 'jobs'), where('status', '==', 'open'))),
            getCountFromServer(query(collection(db, 'disputes'), where('status', '==', 'open'))),
            getCountFromServer(
              query(collection(db, 'identityVerifications'), where('status', '==', 'pending')),
            ),
            getDocs(
              query(
                collection(db, 'transactions'),
                where('type', '==', 'job_payment'),
                where('status', 'in', ['escrowed', 'released']),
              ),
            ),
          ]);

        if (!active) return;

        const escrowVolume = transactionSnapshot.docs.reduce((sum, doc) => {
          const data = doc.data();
          return sum + Number(data.amount || 0);
        }, 0);

        setMetrics({
          activeJobs: jobSnapshot.data().count || 0,
          pendingVerifications: verificationSnapshot.data().count || 0,
          openDisputes: disputeSnapshot.data().count || 0,
          escrowVolume,
        });
        setError(null);
      } catch (loadError) {
        console.error('Failed to load admin dashboard metrics:', loadError);
        if (active) {
          setError('Unable to load live backend metrics right now.');
          setMetrics(defaultMetrics);
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    };

    loadMetrics();
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Dashboard Overview</h1>
        <p className="text-gray-500 text-sm mt-1">Real-time marketplace activity & metrics across Nairobi</p>
      </div>

      {error ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {error}
        </div>
      ) : null}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        <div className="bg-white p-6 rounded-xl border border-gray-100 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-gray-500 text-sm font-medium">Active Jobs</span>
            <div className="p-2.5 bg-green-50 text-green-700 rounded-lg">
              <Briefcase className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-4 flex items-baseline justify-between">
            <span className="text-3xl font-bold text-gray-900">
              {loading ? '—' : metrics.activeJobs}
            </span>
            <span className="text-xs text-green-600 font-semibold flex items-center">
              Live <ArrowUpRight className="w-3 h-3 ml-0.5" />
            </span>
          </div>
          <p className="text-xs text-gray-400 mt-1">Open jobs in the marketplace</p>
        </div>

        <div className="bg-white p-6 rounded-xl border border-gray-100 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-gray-500 text-sm font-medium">Pending Verifications</span>
            <div className="p-2.5 bg-amber-50 text-amber-700 rounded-lg">
              <ShieldCheck className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-4 flex items-baseline justify-between">
            <span className="text-3xl font-bold text-gray-900">
              {loading ? '—' : metrics.pendingVerifications}
            </span>
            <span className="text-xs text-amber-600 font-semibold">Requires Review</span>
          </div>
          <p className="text-xs text-gray-400 mt-1">Identity verification queue</p>
        </div>

        <div className="bg-white p-6 rounded-xl border border-gray-100 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-gray-500 text-sm font-medium">Open Disputes</span>
            <div className="p-2.5 bg-red-50 text-red-700 rounded-lg">
              <AlertTriangle className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-4 flex items-baseline justify-between">
            <span className="text-3xl font-bold text-gray-900">
              {loading ? '—' : metrics.openDisputes}
            </span>
            <span className="text-xs text-red-600 font-semibold">Action Needed</span>
          </div>
          <p className="text-xs text-gray-400 mt-1">Open disputes on the platform</p>
        </div>

        <div className="bg-white p-6 rounded-xl border border-gray-100 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-gray-500 text-sm font-medium">Escrow Volume</span>
            <div className="p-2.5 bg-blue-50 text-blue-700 rounded-lg">
              <TrendingUp className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-4 flex items-baseline justify-between">
            <span className="text-3xl font-bold text-gray-900">
              {loading ? '—' : formatCurrency(metrics.escrowVolume)}
            </span>
            <span className="text-xs text-blue-600 font-semibold">M-Pesa</span>
          </div>
          <p className="text-xs text-gray-400 mt-1">Escrowed + released job payments</p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <Link href="/users" className="group bg-white p-6 rounded-xl border border-gray-100 shadow-sm hover:border-green-600 transition-all">
          <div className="flex items-center space-x-4">
            <div className="p-3 bg-green-100 text-green-800 rounded-xl group-hover:bg-green-700 group-hover:text-white transition-colors">
              <Users className="w-6 h-6" />
            </div>
            <div>
              <h3 className="font-semibold text-gray-900 group-hover:text-green-700">User Management</h3>
              <p className="text-xs text-gray-500 mt-0.5">Review KYC identity submissions & ratings</p>
            </div>
          </div>
        </Link>

        <Link href="/jobs" className="group bg-white p-6 rounded-xl border border-gray-100 shadow-sm hover:border-green-600 transition-all">
          <div className="flex items-center space-x-4">
            <div className="p-3 bg-green-100 text-green-800 rounded-xl group-hover:bg-green-700 group-hover:text-white transition-colors">
              <Briefcase className="w-6 h-6" />
            </div>
            <div>
              <h3 className="font-semibold text-gray-900 group-hover:text-green-700">Job Lifecycle</h3>
              <p className="text-xs text-gray-500 mt-0.5">Monitor open posts & escrow allocations</p>
            </div>
          </div>
        </Link>

        <Link href="/disputes" className="group bg-white p-6 rounded-xl border border-gray-100 shadow-sm hover:border-green-600 transition-all">
          <div className="flex items-center space-x-4">
            <div className="p-3 bg-green-100 text-green-800 rounded-xl group-hover:bg-green-700 group-hover:text-white transition-colors">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <div>
              <h3 className="font-semibold text-gray-900 group-hover:text-green-700">Dispute Center</h3>
              <p className="text-xs text-gray-500 mt-0.5">Resolve employer & worker disputes</p>
            </div>
          </div>
        </Link>
      </div>

      <div className="bg-white p-6 rounded-xl border border-gray-100 shadow-sm space-y-4">
        <h3 className="font-semibold text-gray-900 text-base">Integration Status</h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
          <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
            <span className="text-gray-600 font-medium">M-Pesa Daraja Gateway</span>
            <span className="px-2.5 py-1 bg-green-100 text-green-800 text-xs font-semibold rounded-full flex items-center">
              <CheckCircle className="w-3 h-3 mr-1" /> Active
            </span>
          </div>

          <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
            <span className="text-gray-600 font-medium">Manual KYC Review</span>
            <span className="px-2.5 py-1 bg-green-100 text-green-800 text-xs font-semibold rounded-full flex items-center">
              <CheckCircle className="w-3 h-3 mr-1" /> Active
            </span>
          </div>

          <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
            <span className="text-gray-600 font-medium">FCM Push Messaging</span>
            <span className="px-2.5 py-1 bg-green-100 text-green-800 text-xs font-semibold rounded-full flex items-center">
              <CheckCircle className="w-3 h-3 mr-1" /> Active
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
