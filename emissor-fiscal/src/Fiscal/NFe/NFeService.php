<?php

declare(strict_types=1);

namespace App\Fiscal\NFe;

use App\Support\CertificadoManager;
use App\Support\Contador;
use App\Support\Emitente;
use App\Support\XmlStore;
use App\Support\RegistroEnvios;
use App\Fiscal\EnvioSefaz;
use NFePHP\NFe\Tools;
use NFePHP\NFe\Complements;
use App\Fiscal\Danfe\DanfeComFantasia;
use NFePHP\DA\NFe\Danfe;

/**
 * Orquestra a emissão da NF-e para UM emitente específico:
 * monta -> assina -> envia (síncrono) -> trata protocolo -> persiste XML.
 */
final class NFeService
{
    private Tools $tools;

    public function __construct(
        private string $root,
        private Emitente $emitente,
        private int $ambiente,
        private XmlStore $store,
        private Contador $contador
    ) {
        RegistroEnvios::configurar($root, $emitente->cnpj);
        $cert = CertificadoManager::carregar($root, $emitente->certPath, $emitente->certPassword);
        $this->tools = new Tools($emitente->nfephpConfig($ambiente), $cert);
        $this->tools->model(55);
    }

    /**
     * Emite uma NF-e síncrona.
     * @return array{status:string,chave:string,protocolo:?string,motivo:string,xml:?string}
     */
    public function emitir(array $payload): array
    {
        // nova tentativa de uma nota REJEITADA pela SEFAZ: reaproveita o número (rejeitada não usa a numeração)
        $numero = (int) ($payload['numero'] ?? 0) > 0
            ? (int) $payload['numero']
            : $this->contador->proximo($this->emitente->cnpj, '55', $this->emitente->nfeSerie, $this->ambiente);

        $builder = new NFeBuilder($this->emitente->paraBuilder(), $this->ambiente, $this->emitente->nfeSerie);
        $montada = $builder->montar($payload, $numero);
        /** @var \NFePHP\NFe\Make $make */
        $make = $montada['make'];
        $chave = $montada['chave'];

        $xmlAssinado = $this->tools->signNFe($make->getXML());

        // 23/12/2026 (mesma proteção da NFC-e): com "referencia" (id do pedido/devolução), a nota assinada,
        // a chave e o número ficam guardados ANTES de ir para a SEFAZ. Sem resposta, a nota fica "pendente"
        // (pode ter sido autorizada) e o sistema consulta depois (/v1/nfe/sincronizar, /v1/nfe/referencia).
        $referencia = preg_replace('/[^A-Za-z0-9_-]/', '', (string) ($payload['referencia'] ?? ''));
        if ($referencia !== '') {
            $this->store->salvar($this->emitente->cnpj, $chave, $xmlAssinado, 'pendente');
            EnvioSefaz::gravarReferencia($this->store, $this->emitente->cnpj, $referencia, '55', $chave, $numero, $this->emitente->nfeSerie);
        }

        try {
            $resp = EnvioSefaz::lote($this->tools, $chave, $xmlAssinado); // síncrono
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
                // 103/105: a SEFAZ recebeu e ainda está processando (não é recusa)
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

        if ($protStat === '100') { // Autorizado o uso da NF-e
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

    /** Chave/número guardados para uma referência antes do envio; null se o emissor nunca recebeu. */
    public function porReferencia(string $referencia): ?array
    {
        return EnvioSefaz::lerReferencia($this->store, $this->emitente->cnpj, $referencia);
    }

    private function marcarReferencia(string $referencia, string $chave, int $numero, string $status): void
    {
        if ($referencia !== '') {
            EnvioSefaz::gravarReferencia($this->store, $this->emitente->cnpj, $referencia, '55', $chave, $numero, $this->emitente->nfeSerie, $status);
        }
    }

    /** Situação na SEFAZ de uma NF-e que ficou pendente; se autorizada, guarda o XML autorizado. */
    public function sincronizar(string $chave): array
    {
        return EnvioSefaz::sincronizar($this->tools, $this->store, $this->emitente->cnpj, $chave);
    }

    /** Consulta a situação de uma NF-e pela chave de acesso. */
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

    /** Cancela uma NF-e autorizada (dentro do prazo legal). */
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
        return [
            'status' => $sucesso ? 'cancelado' : 'erro',
            'chave'  => $chave,
            'motivo' => $this->motivo($resp),
            'xml'    => $resp,
        ];
    }

    /**
     * Carta de Correção Eletrônica (CC-e).
     * Corrige erros que NÃO alterem valores, impostos, destinatário ou data.
     */
    public function cartaCorrecao(string $chave, string $correcao, int $seq = 1): array
    {
        $correcao = trim($correcao);
        if (mb_strlen($correcao) < 15) {
            throw new \InvalidArgumentException('A correção deve ter ao menos 15 caracteres.');
        }
        if (mb_strlen($correcao) > 1000) {
            throw new \InvalidArgumentException('A correção não pode passar de 1000 caracteres.');
        }
        $resp = EnvioSefaz::evento($this->tools, "cce-{$chave}-{$seq}", fn () => $this->tools->sefazCCe($chave, $correcao, $seq));
        $sucesso = str_contains($resp, '<cStat>135</cStat>');
        if ($sucesso) {
            $this->store->salvar($this->emitente->cnpj, "{$chave}-cce-{$seq}", $resp, 'eventos');
        }
        return [
            'status' => $sucesso ? 'registrada' : 'erro',
            'chave'  => $chave,
            'motivo' => $this->motivo($resp),
            'xml'    => $resp,
        ];
    }

    /** Gera o PDF da DANFE a partir do XML autorizado já guardado. */
    public function danfe(string $chave): array
    {
        $xml = $this->store->recuperar($this->emitente->cnpj, $chave, 'autorizado');
        if ($xml === null) {
            throw new \RuntimeException("XML autorizado não encontrado para a chave {$chave}.");
        }
        $pdf = ($this->emitente->danfeFantasia && $this->emitente->fantasia !== ''
            ? new DanfeComFantasia($xml) : new Danfe($xml))->render();
        $dir = "{$this->root}/storage/pdf/" . preg_replace('/\D/', '', $this->emitente->cnpj);
        if (!is_dir($dir)) {
            mkdir($dir, 0770, true);
        }
        $arquivo = "{$dir}/{$chave}.pdf";
        file_put_contents($arquivo, $pdf);
        return ['chave' => $chave, 'arquivo' => $arquivo, 'pdf_base64' => base64_encode($pdf)];
    }

    /** Testa a comunicação com a SEFAZ (status do serviço). */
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
        $resp = EnvioSefaz::evento($this->tools, "inutilizacao-55-{$serie}-{$nIni}-{$nFin}", fn () => $this->tools->sefazInutiliza($serie, $nIni, $nFin, $justificativa));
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

    private function motivo(string $resp): string
    {
        $st = new \DOMDocument();
        $st->loadXML($resp);
        $c = $st->getElementsByTagName('cStat')->item(0)->nodeValue ?? '';
        $x = $st->getElementsByTagName('xMotivo')->item(0)->nodeValue ?? '';
        return trim("{$c} - {$x}");
    }
}
