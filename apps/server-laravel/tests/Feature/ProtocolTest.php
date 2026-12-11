<?php

namespace Tests\Feature;

use App\Services\AuthService;
use Tests\TestCase;

class ProtocolTest extends TestCase
{
    public function test_health_unknown_route_and_security_headers(): void
    {
        $this->getJson('/health')->assertOk()->assertJsonPath('status', 'ok')
            ->assertHeader('X-Content-Type-Options', 'nosniff')->assertHeader('Referrer-Policy', 'no-referrer')->assertHeader('X-Frame-Options', 'DENY');
        $this->assertStringContainsString('no-store', (string) $this->getJson('/health')->headers->get('Cache-Control'));
        $this->getJson('/nimporte/quoi')->assertStatus(404)->assertJsonPath('error.code', 'NOT_FOUND');
        $this->deleteJson('/health')->assertStatus(405)->assertJsonPath('error.code', 'METHOD_NOT_ALLOWED');
        $this->getJson('/')->assertStatus(404);
    }

    public function test_no_stray_routes_are_exposed(): void
    {
        $this->getJson('/sanctum/csrf-cookie')->assertStatus(404);
        $this->getJson('/storage/x')->assertStatus(404);
    }

    public function test_invalid_json_and_non_object_bodies_are_refused(): void
    {
        $this->call('POST', '/auth/login', [], [], [], ['CONTENT_TYPE' => 'application/json', 'HTTP_ACCEPT' => 'application/json'], '{pas du json')->assertStatus(400)->assertJsonPath('error.code', 'INVALID_JSON');
        $this->call('POST', '/auth/login', [], [], [], ['CONTENT_TYPE' => 'application/json', 'HTTP_ACCEPT' => 'application/json'], '[1,2]')->assertStatus(400)->assertJsonPath('error.code', 'INVALID_JSON');
        $this->postJson('/auth/login', ['username' => 'a'])->assertStatus(400)->assertJsonPath('error.code', 'INVALID_BODY');
    }

    public function test_cors_only_for_declared_origins(): void
    {
        $ok = $this->call('OPTIONS', '/auth/login', [], [], [], ['HTTP_ORIGIN' => 'https://gestion.test', 'HTTP_ACCESS_CONTROL_REQUEST_METHOD' => 'POST', 'HTTP_ACCESS_CONTROL_REQUEST_HEADERS' => 'authorization,content-type']);
        $this->assertSame('https://gestion.test', $ok->headers->get('Access-Control-Allow-Origin'));
        // Avec une seule origine déclarée, la bibliothèque renvoie toujours celle-ci : le navigateur refuse alors toute autre origine.
        // L'essentiel : l'origine pirate n'est JAMAIS autorisée en retour.
        $no = $this->call('OPTIONS', '/auth/login', [], [], [], ['HTTP_ORIGIN' => 'https://pirate.test', 'HTTP_ACCESS_CONTROL_REQUEST_METHOD' => 'POST']);
        $this->assertNotSame('https://pirate.test', $no->headers->get('Access-Control-Allow-Origin'));
        $this->assertNotSame('*', $no->headers->get('Access-Control-Allow-Origin'));
        $get = $this->getJson('/health', ['Origin' => 'https://pirate.test']);
        $this->assertNotSame('https://pirate.test', $get->headers->get('Access-Control-Allow-Origin'));
        $this->assertNotSame('*', $get->headers->get('Access-Control-Allow-Origin'));
    }

    public function test_oversized_body_is_refused(): void
    {
        $this->call('POST', '/auth/login', [], [], [], ['CONTENT_TYPE' => 'application/json', 'HTTP_ACCEPT' => 'application/json'], str_repeat('a', 7 * 1024 * 1024))
            ->assertStatus(413)->assertJsonPath('error.code', 'BODY_TOO_LARGE');
    }

    public function test_internal_errors_reveal_nothing(): void
    {
        $this->mock(AuthService::class, fn ($m) => $m->shouldReceive('login')->andThrow(new \RuntimeException('SQLSTATE secret /var/www/chemin')));
        $r = $this->postJson('/auth/login', ['username' => 'a', 'password' => 'b']);
        $r->assertStatus(500)->assertJsonPath('error.code', 'INTERNAL_ERROR')->assertJsonPath('error.message', 'Erreur interne');
        $this->assertStringNotContainsString('SQLSTATE', $r->getContent());
        $this->assertStringNotContainsString('/var/www', $r->getContent());
    }
}
