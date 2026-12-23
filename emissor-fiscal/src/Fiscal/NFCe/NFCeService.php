<?php

declare(strict_types=1);

namespace App\Fiscal\NFCe;

use App\Support\CertificadoManager;
use App\Support\Contador;
use App\Support\Emitente;
use App\Support\XmlStore;
use App\Support\RegistroEnvios;
use App\Fiscal\EnvioSefaz;
use NFePHP\NFe\Tools;
use NFePHP\NFe\Complements;
use App\Fiscal\Danfe\DanfceComFantasia;
use NFePHP\DA\NFe\Danfce;

/**
 * Orquestra a emissão da NFC-e (modelo 65) para um emitente.
 * A NFC-e é sempre síncrona e exige CSC/CSCid configurados (o QR Code é
 * gerado na assinatura). Não há Carta de Correção para NFC-e.
 */
final class NFCeService
{
    private Tools $tools;

    public function __construct(
        private string $root,
        private Emitente $emitente,
        private int $ambiente,
        private XmlStore $store,
        private Contador $contador
    ) {
        if ($emitente->csc === '' || $emitente->cscId === '') {
            throw new \RuntimeException(
                "Emitente {$emitente->cnpj} sem CSC/CSCid configurados — obrigatórios para NFC-e."
            );
        }
        RegistroEnvios::configurar($root, $emitente->cnpj);
        $cert = CertificadoManager::carregar($root, $emitente->certPath, $emitente->certPassword);
        $this->tools = new Tools($emitente->nfephpConfig($ambiente), $cert);
        $this->tools->model(65);
    }

    /**
     * Emite uma NFC-e síncrona.
     * @return array{status:string,chave:string,protocolo:?string,motivo:string,xml:?string}
     */
    public function emitir(array $payload): array
    {
        // nova tentativa de uma nota REJEITADA pela SEFAZ: reaproveita o número (rejeitada não usa a numeração)
        $numero = (int) ($payload['numero'] ?? 0) > 0
            ? (int) $payload['numero']
            : $this->contador->proximo($this->emitente->cnpj, '65', $this->emitente->nfceSerie, $this->ambiente);

        $builder = new NFCeBuilder($this->emitente->paraBuilder(), $this->ambiente, $this->emitente->nfceSerie);
        $montada = $builder->montar($payload, $numero);
        /** @var \NFePHP\NFe\Make $make */
        $make = $montada['make'];
        $chave = $montada['chave'];

        // signNFe com model 65 injeta o QR Code (infNFeSupl) usando o CSC/CSCid.
        $xmlAssinado = $this->tools->signNFe($make->getXML());

        // Com "referencia" (ex.: id da venda), a chave e o número ficam guardados ANTES de ir para a SEFAZ.
        // Se a SEFAZ demorar ou a conexão cair, a nota fica "pendente" (pode ter sido autorizada):
        // o sistema consulta depois pela chave (/v1/nfce/sincronizar) ou pela referência (/v1/nfce/referencia).
        $referencia = preg_replace('/[^A-Za-z0-9_-]/', '', (string) ($payload['referencia'] ?? ''));
        if ($referencia !== '') {
            $this->store->salvar($this->emitente->cnpj, $chave, $xmlAssinado, 'pendente');
            EnvioSefaz::gravarReferencia($this->store, $this->emitente->cnpj, $referencia, '65', $chave, $numero, $this->emitente->nfceSerie);
        }

        // Contingência offline: não vai à SEFAZ agora; o sistema chama /v1/nfce/transmitir depois.
        if (is_array($payload['contingencia'] ?? null)) {
            $this->store->salvar($this->emitente->cnpj, $chave, $xmlAssinado, 'contingencia');
            return [
                'status' => 'contingencia', 'chave' => $chave, 'numero' => $numero, 'protocolo' => null,
                'motivo' => 'Emitida em contingência offline: transmitir à SEFAZ em até 24 h.', 'xml' => $xmlAssinado,
            ];
        }

        try {
            $resp = EnvioSefaz::lote($this->tools, $chave, $xmlAssinado); // sempre síncrono
        } catch (\Throwable $e) {
            if ($referencia === '') {
                throw $e;
            }
            return [
                'status' => 'pendente', 'chave' => $chave, 'numero' => $numero, 'protocolo' => null,
                'motivo' => 'SEFAZ sem resposta: ' . $e->getMessage(), 'xml' => null,
            ];
        }

        $st = new \DOMDocument();
        $st->loadXML($resp);
        $cStat = $st->getElementsByTagName('cStat')->item(0)->nodeValue ?? '';
        $xMotivo = $st->getElementsByTagName('xMotivo')->item(0)->nodeValue ?? '';

        $protNFe = $st->getElementsByTagName('protNFe')->item(0);
        if ($protNFe === null) {
            if ($referencia !== '' && EnvioSefaz::emProcessamento($cStat)) {
                // 103/105: a SEFAZ recebeu e ainda está processando (não é recusa): fica pendente e é consultada depois
                return [
                    'status' => 'pendente', 'chave' => $chave, 'numero' => $numero, 'protocolo' => null,
                    'motivo' => trim("{$cStat} - {$xMotivo}") . ' (SEFAZ ainda processando)', 'xml' => null,
                ];
            }
            $this->store->salvar($this->emitente->cnpj, $chave, $xmlAssinado, 'rejeitado');
            $this->marcarReferencia($referencia, $chave, $numero, 'rejeitado');
            return [
                'status' => 'rejeitado', 'chave' => $chave, 'numero' => $numero, 'protocolo' => null,
                'motivo' => trim("{$cStat} - {$xMotivo}"), 'xml' => null,
            ];
        }

        $protStat = $protNFe->getElementsByTagName('cStat')->item(0)->nodeValue ?? '';
        $protMotivo = $protNFe->getElementsByTagName('xMotivo')->item(0)->nodeValue ?? '';
        $nProt = $protNFe->getElementsByTagName('nProt')->item(0)->nodeValue ?? null;

        if ($protStat === '100') {
            $xmlProc = Complements::toAuthorize($xmlAssinado, $resp);
            $arquivo = $this->store->salvar($this->emitente->cnpj, $chave, $xmlProc, 'autorizado');
            $this->marcarReferencia($referencia, $chave, $numero, 'autorizado');
            return [
                'status' => 'autorizado', 'chave' => $chave, 'numero' => $numero, 'protocolo' => $nProt,
                'motivo' => trim("{$protStat} - {$protMotivo}"), 'xml' => $xmlProc, 'arquivo' => $arquivo,
            ];
        }

        $this->store->salvar($this->emitente->cnpj, $chave, $xmlAssinado, 'rejeitado');
        $this->marcarReferencia($referencia, $chave, $numero, 'rejeitado');
        return [
            'status' => 'rejeitado', 'chave' => $chave, 'numero' => $numero, 'protocolo' => $nProt,
            'motivo' => trim("{$protStat} - {$protMotivo}"), 'xml' => null,
        ];
    }

    /** Chave/número guardados para uma referência (venda) antes do envio; null se o emissor nunca recebeu. */
    public function porReferencia(string $referencia): ?array
    {
        return EnvioSefaz::lerReferencia($this->store, $this->emitente->cnpj, $referencia);
    }

    /** Depois da resposta da SEFAZ: a referência guarda como terminou (sem isso = ficou sem resposta). */
    private function marcarReferencia(string $referencia, string $chave, int $numero, string $status): void
    {
        if ($referencia !== '') {
            EnvioSefaz::gravarReferencia($this->store, $this->emitente->cnpj, $referencia, '65', $chave, $numero, $this->emitente->nfceSerie, $status);
        }
    }

    /**
     * Situação de uma nota pendente na SEFAZ. autorizado (guarda o XML autorizado), cancelado,
     * nao_consta (cStat 217: o número não foi usado -> inutilizar) ou pendente (SEFAZ ainda sem resposta).
     */
    public function sincronizar(string $chave): array
    {
        return EnvioSefaz::sincronizar($this->tools, $this->store, $this->emitente->cnpj, $chave);
    }

    /**
     * Transmite uma NFC-e emitida em contingência offline. autorizado (guarda o XML autorizado),
     * rejeitado (precisa de correção) ou pendente (SEFAZ ainda fora).
     */
    public function transmitir(string $chave): array
    {
        $xml = $this->store->recuperar($this->emitente->cnpj, $chave, 'contingencia');
        if ($xml === null) {
            throw new \RuntimeException("NFC-e em contingência não encontrada para a chave {$chave}.");
        }
        if ($this->store->recuperar($this->emitente->cnpj, $chave, 'autorizado') !== null) {
            return $this->sincronizar($chave);
        }
        try {
            $resp = EnvioSefaz::lote($this->tools, $chave, $xml);
        } catch (\Throwable $e) {
            return ['status' => 'pendente', 'chave' => $chave, 'protocolo' => null, 'motivo' => 'SEFAZ sem resposta: ' . $e->getMessage()];
        }
        $st = new \DOMDocument();
        $st->loadXML($resp);
        $prot = $st->getElementsByTagName('protNFe')->item(0);
        $cStat = $prot ? ($prot->getElementsByTagName('cStat')->item(0)->nodeValue ?? '') : ($st->getElementsByTagName('cStat')->item(0)->nodeValue ?? '');
        $xMotivo = $prot ? ($prot->getElementsByTagName('xMotivo')->item(0)->nodeValue ?? '') : ($st->getElementsByTagName('xMotivo')->item(0)->nodeValue ?? '');
        $nProt = $prot ? ($prot->getElementsByTagName('nProt')->item(0)->nodeValue ?? null) : null;
        if ($cStat === '100' || $cStat === '150') {
            $this->store->salvar($this->emitente->cnpj, $chave, Complements::toAuthorize($xml, $resp), 'autorizado');
            return ['status' => 'autorizado', 'chave' => $chave, 'protocolo' => $nProt, 'motivo' => trim("{$cStat} - {$xMotivo}")];
        }
        if ($cStat === '204' || $cStat === '539') {
            return $this->sincronizar($chave); // duplicidade: já foi autorizada antes
        }
        if ($cStat === '108' || $cStat === '109' || $cStat === '' || (!$prot && EnvioSefaz::emProcessamento($cStat))) {
            return ['status' => 'pendente', 'chave' => $chave, 'protocolo' => null, 'motivo' => trim("{$cStat} - {$xMotivo}")];
        }
        return ['status' => 'rejeitado', 'chave' => $chave, 'protocolo' => null, 'motivo' => trim("{$cStat} - {$xMotivo}")];
    }

    public function consultar(string $chave): array
    {
        $resp = $this->tools->sefazConsultaChave($chave);
        $st = new \DOMDocument();
        $st->loadXML($resp);
        return [
            'chave'  => $chave,
            'cStat'  => $st->getElementsByTagName('cStat')->item(0)->nodeValue ?? '',
            'motivo' => $st->getElementsByTagName('xMotivo')->item(0)->nodeValue ?? '',
            'xml'    => $resp,
        ];
    }

    /**
     * Cancela uma NFC-e. Atenção: o prazo de cancelamento da NFC-e é curto e
     * varia por UF (frequentemente 30 minutos) — fora do prazo, rejeita.
     */
    public function cancelar(string $chave, string $protocolo, string $justificativa): array
    {
        if (mb_strlen($justificativa) < 15) {
            throw new \InvalidArgumentException('Justificativa deve ter ao menos 15 caracteres.');
        }
        $resp = EnvioSefaz::evento($this->tools, "cancelamento-{$chave}", fn () => $this->tools->sefazCancela($chave, $justificativa, $protocolo));
        $sucesso = str_contains($resp, '<cStat>135</cStat>') || str_contains($resp, '<cStat>155</cStat>');
        if ($sucesso) {
            $this->store->salvar($this->emitente->cnpj, "{$chave}-canc", $resp, 'eventos');
        }
        $st = new \DOMDocument();
        $st->loadXML($resp);
        return [
            'status' => $sucesso ? 'cancelado' : 'erro',
            'chave'  => $chave,
            'motivo' => trim(
                ($st->getElementsByTagName('cStat')->item(0)->nodeValue ?? '') . ' - ' .
                ($st->getElementsByTagName('xMotivo')->item(0)->nodeValue ?? '')
            ),
            'xml'    => $resp,
        ];
    }

    /** Gera o PDF da DANFCE (cupom 80mm) a partir do XML autorizado. */
    /**
     * Inutilização de numeração (faixa de números que não viraram nota autorizada). cStat 102 = homologada.
     */
    public function inutilizar(int $serie, int $nIni, int $nFin, string $justificativa): array
    {
        $justificativa = trim($justificativa);
        if (mb_strlen($justificativa) < 15) {
            throw new \InvalidArgumentException('Justificativa deve ter ao menos 15 caracteres.');
        }
        if ($nIni < 1 || $nFin < $nIni) {
            throw new \InvalidArgumentException('Faixa de numeração inválida.');
        }
        $resp = EnvioSefaz::evento($this->tools, "inutilizacao-65-{$serie}-{$nIni}-{$nFin}", fn () => $this->tools->sefazInutiliza($serie, $nIni, $nFin, $justificativa));
        $st = new \DOMDocument();
        $st->loadXML($resp);
        $infInut = $st->getElementsByTagName('infInut');
        $no = $infInut->length ? $infInut->item($infInut->length - 1) : $st;
        $cStat = $no->getElementsByTagName('cStat')->item(0)->nodeValue ?? '';
        $xMotivo = $no->getElementsByTagName('xMotivo')->item(0)->nodeValue ?? '';
        $nProt = $no->getElementsByTagName('nProt')->item(0)->nodeValue ?? '';
        $sucesso = $cStat === '102';
        if ($sucesso) {
            $this->store->salvar($this->emitente->cnpj, "inut-{$serie}-{$nIni}-{$nFin}", $resp, 'eventos');
        }
        return [
            'status'    => $sucesso ? 'inutilizado' : 'erro',
            'protocolo' => $nProt,
            'motivo'    => trim("{$cStat} - {$xMotivo}"),
            'xml'       => $resp,
        ];
    }

    public function danfce(string $chave): array
    {
        // autorizada; senão a emitida em contingência (o DANFCE sai com "EMITIDA EM CONTINGÊNCIA")
        $xml = $this->store->recuperar($this->emitente->cnpj, $chave, 'autorizado')
            ?? $this->store->recuperar($this->emitente->cnpj, $chave, 'contingencia');
        if ($xml === null) {
            throw new \RuntimeException("XML autorizado não encontrado para a chave {$chave}.");
        }
        $pdf = ($this->emitente->danfeFantasia && $this->emitente->fantasia !== ''
            ? new DanfceComFantasia($xml) : new Danfce($xml))->render();
        $dir = "{$this->root}/storage/pdf/" . preg_replace('/\D/', '', $this->emitente->cnpj);
        if (!is_dir($dir)) {
            mkdir($dir, 0770, true);
        }
        $arquivo = "{$dir}/{$chave}.pdf";
        file_put_contents($arquivo, $pdf);
        $sup = new \DOMDocument();
        @$sup->loadXML($xml);
        $qrNode = $sup->getElementsByTagName('qrCode')->item(0);
        $urlNode = $sup->getElementsByTagName('urlChave')->item(0);
        return ['chave' => $chave, 'arquivo' => $arquivo, 'pdf_base64' => base64_encode($pdf), 'qrCode' => $qrNode ? $qrNode->nodeValue : null, 'urlChave' => $urlNode ? $urlNode->nodeValue : null];
    }

    public function statusServico(): array
    {
        $resp = $this->tools->sefazStatus();
        $st = new \DOMDocument();
        $st->loadXML($resp);
        return [
            'cStat'    => $st->getElementsByTagName('cStat')->item(0)->nodeValue ?? '',
            'motivo'   => $st->getElementsByTagName('xMotivo')->item(0)->nodeValue ?? '',
            'ambiente' => $this->ambiente === 1 ? 'producao' : 'homologacao',
            'emitente' => $this->emitente->cnpj,
        ];
    }
}
