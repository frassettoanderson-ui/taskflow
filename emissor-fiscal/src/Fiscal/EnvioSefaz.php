<?php

declare(strict_types=1);

namespace App\Fiscal;

use App\Support\RegistroEnvios;
use App\Support\XmlStore;
use NFePHP\NFe\Complements;
use NFePHP\NFe\Tools;

/**
 * Regras de envio à SEFAZ comuns à NF-e (55) e à NFC-e (65), num lugar só (23/12/2026).
 */
final class EnvioSefaz
{
    /**
     * Envia UMA nota assinada (síncrono). Registra o XML antes e a resposta depois.
     * Lança se a SEFAZ não responder (quem chama decide se a nota fica pendente).
     */
    public static function lote(Tools $tools, string $chave, string $xmlAssinado): string
    {
        RegistroEnvios::enviado("nota-{$chave}", $xmlAssinado);
        $idLote = str_pad((string) random_int(1, 999999999), 15, '0', STR_PAD_LEFT);
        try {
            $resp = $tools->sefazEnviaLote([$xmlAssinado], $idLote, 1); // síncrono
        } catch (\Throwable $e) {
            RegistroEnvios::semResposta("nota-{$chave}", $e);
            throw $e;
        }
        RegistroEnvios::resposta("nota-{$chave}", $resp);
        return $resp;
    }

    /**
     * Evento (cancelamento, carta de correção, inutilização): a biblioteca monta o XML por dentro,
     * então o pedido é gravado logo depois da chamada (com ou sem resposta), junto com a resposta.
     */
    public static function evento(Tools $tools, string $rotulo, callable $chamada): string
    {
        $tools->lastRequest = '';
        try {
            $resp = (string) $chamada();
        } catch (\Throwable $e) {
            RegistroEnvios::pedido($rotulo, (string) $tools->lastRequest);
            RegistroEnvios::semResposta($rotulo, $e);
            throw $e;
        }
        RegistroEnvios::pedido($rotulo, (string) $tools->lastRequest);
        RegistroEnvios::resposta($rotulo, $resp);
        return $resp;
    }

    /**
     * Lote sem protocolo da nota: 103 (lote recebido) e 105 (lote em processamento) NÃO são recusa.
     * A SEFAZ pode não processar na hora mesmo no envio síncrono (MOC): a nota pode sair autorizada depois.
     */
    public static function emProcessamento(string $cStat): bool
    {
        return $cStat === '103' || $cStat === '105';
    }

    /**
     * Situação de uma nota na SEFAZ pela chave. autorizado (guarda o XML autorizado, se tiver o assinado),
     * cancelado, nao_consta (cStat 217: a SEFAZ não tem a nota) ou pendente (SEFAZ sem resposta).
     */
    public static function sincronizar(Tools $tools, XmlStore $store, string $cnpj, string $chave): array
    {
        try {
            $resp = $tools->sefazConsultaChave($chave);
        } catch (\Throwable $e) {
            return ['status' => 'pendente', 'chave' => $chave, 'protocolo' => null, 'motivo' => 'SEFAZ sem resposta: ' . $e->getMessage()];
        }
        $st = new \DOMDocument();
        $st->loadXML($resp);
        $cStat = $st->getElementsByTagName('cStat')->item(0)->nodeValue ?? '';
        $xMotivo = $st->getElementsByTagName('xMotivo')->item(0)->nodeValue ?? '';
        $prot = $st->getElementsByTagName('protNFe')->item(0);
        $pStat = $prot ? ($prot->getElementsByTagName('cStat')->item(0)->nodeValue ?? '') : '';
        $nProt = $prot ? ($prot->getElementsByTagName('nProt')->item(0)->nodeValue ?? null) : null;
        if ($cStat === '101' || $cStat === '135' || $cStat === '155') {
            return ['status' => 'cancelado', 'chave' => $chave, 'protocolo' => $nProt, 'motivo' => trim("{$cStat} - {$xMotivo}")];
        }
        if ($cStat === '100' || $pStat === '100') {
            $assinado = $store->recuperar($cnpj, $chave, 'pendente')
                ?? $store->recuperar($cnpj, $chave, 'contingencia')
                ?? $store->recuperar($cnpj, $chave, 'rejeitado');
            if ($assinado !== null && $store->recuperar($cnpj, $chave, 'autorizado') === null) {
                try {
                    $store->salvar($cnpj, $chave, Complements::toAuthorize($assinado, $resp), 'autorizado');
                } catch (\Throwable) {
                    $store->salvar($cnpj, "{$chave}-consulta", $resp, 'eventos');
                }
            }
            return ['status' => 'autorizado', 'chave' => $chave, 'protocolo' => $nProt, 'motivo' => trim("{$cStat} - {$xMotivo}"),
                'xml' => $store->recuperar($cnpj, $chave, 'autorizado')];
        }
        if ($cStat === '217') {
            return ['status' => 'nao_consta', 'chave' => $chave, 'protocolo' => null, 'motivo' => trim("{$cStat} - {$xMotivo}")];
        }
        return ['status' => 'pendente', 'chave' => $chave, 'protocolo' => null, 'motivo' => trim("{$cStat} - {$xMotivo}")];
    }

    /** Guarda (ou atualiza) a chave e o número reservados para uma referência (id da venda/pedido/devolução). */
    public static function gravarReferencia(XmlStore $store, string $cnpj, string $referencia, string $modelo, string $chave, int $numero, int $serie, ?string $status = null): void
    {
        $store->salvar($cnpj, "ref-{$referencia}", (string) json_encode([
            'chave' => $chave, 'numero' => $numero, 'serie' => $serie, 'modelo' => $modelo, 'em' => date('c'),
            'status' => $status, // null = sem resposta da SEFAZ ainda
        ]), 'referencias');
    }

    public static function lerReferencia(XmlStore $store, string $cnpj, string $referencia): ?array
    {
        $referencia = preg_replace('/[^A-Za-z0-9_-]/', '', $referencia);
        $j = $referencia === '' ? null : $store->recuperar($cnpj, "ref-{$referencia}", 'referencias');
        return $j ? json_decode($j, true) : null;
    }
}
