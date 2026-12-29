import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { cookiePase, duracionPase, firmarPase } from '@/lib/admin-pase';

function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export async function POST(req: NextRequest) {
  const { password } = await req.json();
  const adminPassword = process.env.ADMIN_PASSWORD;

  if (!adminPassword) {
    return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 });
  }

  if (typeof password !== 'string' || !safeCompare(password, adminPassword)) {
    return NextResponse.json({ error: 'Incorrect password' }, { status: 401 });
  }

  const response = NextResponse.json({ success: true });
  response.cookies.set(cookiePase, firmarPase(Date.now() + duracionPase * 1000, adminPassword), {
    httpOnly: true, sameSite: 'strict', secure: req.nextUrl.protocol === 'https:',
    path: '/api/admin', maxAge: duracionPase,
  });
  return response;
}

export function DELETE() {
  const response = NextResponse.json({ success: true });
  response.cookies.set(cookiePase, '', { path: '/api/admin', maxAge: 0 });
  return response;
}
