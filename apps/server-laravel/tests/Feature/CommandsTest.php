<?php

namespace Tests\Feature;

use Tests\TestCase;

class CommandsTest extends TestCase
{
    public function test_a_remote_decision_is_queued_then_applied_by_the_register(): void
    {
        $admin = $this->adminHeaders();
        $d = $this->pairedDevice('pos', $admin);
        $cmd = fn (array $p) => ['type' => 'movement.review', 'payload' => $p];

        // refusés : décision inconnue, rejet sans motif, identifiant invalide, type inconnu
        $this->postJson('/admin/commands', $cmd(['movementId' => 'm1', 'decision' => 'peut-etre']), $admin)->assertStatus(400);
        $this->postJson('/admin/commands', $cmd(['movementId' => 'm1', 'decision' => 'rejected']), $admin)->assertStatus(400)->assertJsonPath('error.code', 'REASON_REQUIRED');
        $this->postJson('/admin/commands', $cmd(['movementId' => 'pas valide!', 'decision' => 'validated']), $admin)->assertStatus(400);
        $this->postJson('/admin/commands', ['type' => 'rm -rf', 'payload' => []], $admin)->assertStatus(400);
        $this->postJson('/admin/commands', $cmd(['movementId' => 'm1', 'decision' => 'validated']))->assertStatus(401);

        // déposée une seule fois même si on clique deux fois
        $id = $this->postJson('/admin/commands', $cmd(['movementId' => 'm1', 'decision' => 'validated']), $admin)->assertStatus(202)->json('id');
        $this->assertSame($id, $this->postJson('/admin/commands', $cmd(['movementId' => 'm1', 'decision' => 'validated']), $admin)->assertStatus(202)->json('id'));
        $this->postJson('/admin/commands', $cmd(['movementId' => 'm2', 'decision' => 'rejected', 'reason' => 'Sans justificatif']), $admin)->assertStatus(202);

        // la caisse les récupère (et seulement la caisse)
        $this->getJson('/sync/commands')->assertStatus(401);
        $list = $this->getJson('/sync/commands', $d['headers'])->assertOk()->json('commands');
        $this->assertCount(2, $list);
        $this->assertSame('validated', $list[0]['payload']['decision']);
        $this->assertSame('Sans justificatif', $list[1]['payload']['reason']);

        // résultat renvoyé : la commande ne revient plus
        $this->postJson("/sync/commands/{$id}/result", ['ok' => true, 'message' => 'Appliquée'], $d['headers'])->assertOk();
        $this->postJson("/sync/commands/{$id}/result", ['ok' => true], $d['headers'])->assertStatus(404);
        $this->assertCount(1, $this->getJson('/sync/commands', $d['headers'])->json('commands'));
    }

    public function test_admin_can_queue_a_register_sessions_cut_once(): void
    {
        $admin = $this->adminHeaders();
        $d = $this->pairedDevice('pos', $admin);
        $a = $this->postJson('/admin/commands', ['type' => 'sessions.revoke', 'payload' => []], $admin)->assertStatus(202)->json('id');
        $this->assertSame($a, $this->postJson('/admin/commands', ['type' => 'sessions.revoke', 'payload' => []], $admin)->assertStatus(202)->json('id'));
        $list = $this->getJson('/sync/commands', $d['headers'])->assertOk()->json('commands');
        $this->assertSame('sessions.revoke', $list[0]['type']);
    }

    public function test_a_closing_can_be_validated_or_refused_remotely(): void
    {
        $admin = $this->adminHeaders();
        $d = $this->pairedDevice('pos', $admin);
        $cmd = fn (array $p) => ['type' => 'closing.review', 'payload' => $p];

        $this->postJson('/admin/commands', $cmd(['sessionId' => 's1', 'decision' => 'peut-etre']), $admin)->assertStatus(400);
        $this->postJson('/admin/commands', $cmd(['sessionId' => 's1', 'decision' => 'refused']), $admin)->assertStatus(400)->assertJsonPath('error.code', 'REASON_REQUIRED');
        $this->postJson('/admin/commands', $cmd(['sessionId' => 'pas valide!', 'decision' => 'validated']), $admin)->assertStatus(400);

        $id = $this->postJson('/admin/commands', $cmd(['sessionId' => 's1', 'decision' => 'validated']), $admin)->assertStatus(202)->json('id');
        $this->assertSame($id, $this->postJson('/admin/commands', $cmd(['sessionId' => 's1', 'decision' => 'validated']), $admin)->assertStatus(202)->json('id'));
        $this->postJson('/admin/commands', $cmd(['sessionId' => 's2', 'decision' => 'refused', 'reason' => 'Recomptez']), $admin)->assertStatus(202);

        $list = $this->getJson('/sync/commands', $d['headers'])->assertOk()->json('commands');
        $this->assertCount(2, $list);
        $this->assertSame('closing.review', $list[0]['type']);
        $this->assertSame('s1', $list[0]['payload']['sessionId']);
        $this->assertSame('Recomptez', $list[1]['payload']['reason']);
    }

    public function test_a_refund_request_can_be_approved_or_refused_remotely(): void
    {
        $admin = $this->adminHeaders();
        $d = $this->pairedDevice('pos', $admin);
        $cmd = fn (array $p) => ['type' => 'refund.review', 'payload' => $p];
        $this->postJson('/admin/commands', $cmd(['requestId' => 'r1', 'decision' => 'validated']), $admin)->assertStatus(400);
        $this->postJson('/admin/commands', $cmd(['requestId' => 'r1', 'decision' => 'refused']), $admin)->assertStatus(400)->assertJsonPath('error.code', 'REASON_REQUIRED');
        $id = $this->postJson('/admin/commands', $cmd(['requestId' => 'r1', 'decision' => 'approved']), $admin)->assertStatus(202)->json('id');
        $this->assertSame($id, $this->postJson('/admin/commands', $cmd(['requestId' => 'r1', 'decision' => 'approved']), $admin)->assertStatus(202)->json('id'));
        $list = $this->getJson('/sync/commands', $d['headers'])->assertOk()->json('commands');
        $this->assertSame(['refund.review', 'r1', 'approved'], [$list[0]['type'], $list[0]['payload']['requestId'], $list[0]['payload']['decision']]);
        // action du caissier (annulation, remise, tiroir…) validée à distance : même forme
        $a = fn (array $p) => ['type' => 'approval.review', 'payload' => $p];
        $this->postJson('/admin/commands', $a(['requestId' => 'req-1', 'decision' => 'refused']), $admin)->assertStatus(400)->assertJsonPath('error.code', 'REASON_REQUIRED');
        $this->postJson('/admin/commands', $a(['requestId' => 'req-1', 'decision' => 'approved']), $admin)->assertStatus(202);
        $types = array_column($this->getJson('/sync/commands', $d['headers'])->assertOk()->json('commands'), 'type');
        $this->assertContains('approval.review', $types);
    }
}
