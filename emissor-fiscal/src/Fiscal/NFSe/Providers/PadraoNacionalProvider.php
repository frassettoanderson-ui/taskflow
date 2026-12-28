<?php

declare(strict_types=1);

namespace App\Fiscal\NFSe\Providers;

use App\Fiscal\NFSe\NFSeProvider;
use App\Support\Emitente;
use NFePHP\Common\Certificate;
use NFePHP\Common\Signer;

/**
 * Provider do Padrão Nacional da NFS-e (Ambiente de Dados Nacional / SEFIN Nacional).
 *
 * Fluxo: monta o DPS (Declaração de Prestação de Serviços) -> assina (XMLDSig)
 * -> gzip + base64 -> POST REST. A API nacional autentica por **mTLS**: o
 * próprio certificado A1 do emitente é apresentado como certificado de cliente
 * TLS (não há token/API key).
 *
 * ⚠️ VERIFICAR EM HOMOLOGAÇÃO (produção restrita) antes de produção:
 *   - URLs base e caminhos dos endpoints (mudam conforme o MOC vigente).
 *   - Versão do leiaute do DPS e nomes/obrigatoriedade dos campos.
 *   - Se o emitente está CREDENCIADO no ambiente nacional para o município.
 *   - Formato exato do Id do infDPS e da resposta (chaveAcesso, nfseXmlGZipB64).
 * Referência: https://www.gov.br/nfse  (MOC + esquemas XSD)
 */
final class PadraoNacionalProvider implements NFSeProvider
{
    private const BASE_PRODUCAO = 'https://sefin.nfse.gov.br/sefinnacional';
    /** Leiaute 1.02 (NT 009): em produção tem endpoint próprio, que só aceita 1.02; o antigo só aceita até 1.01. */
    private const BASE_PRODUCAO_102 = 'https://sefin.nfse.gov.br/v2';
    /** A produção restrita (testes) só aceita 1.02 (E1235), no mesmo endereço de sempre. */
    private const BASE_HOMOLOG  = 'https://sefin.producaorestrita.nfse.gov.br/sefinnacional';

    public function nome(): string
    {
        return 'nacional';
    }

    public function precisaCertificado(): bool
    {
        return true;
    }

    public function emitir(Emitente $emitente, ?Certificate $cert, array $payload, int $ambiente): array
    {
        $numero = (int) ($payload['numero'] ?? 1); // idealmente vem do Contador (ver NFSeService)
        $serie = (int) ($payload['serie'] ?? 1);

        $leiaute = $this->leiaute($emitente, $ambiente);
        $dps = $this->montarDPS($emitente, $payload, $ambiente, $numero, $serie, $leiaute);
        $assinado = Signer::sign($cert, $dps, 'infDPS', 'Id');
        $assinado = $this->normalizarXml($assinado);
        \App\Support\RegistroEnvios::enviado("nfse-dps-{$serie}-{$numero}", $assinado); // a DPS legível, antes do envio

        $gzB64 = base64_encode(gzencode($assinado));
        $resp = $this->request($cert, 'POST', '/nfse', $ambiente, ['dpsXmlGZipB64' => $gzB64], $leiaute);

        $body = json_decode($resp['body'], true) ?: [];

        if ($resp['status'] === 201 || $resp['status'] === 200) {
            $nfseXml = isset($body['nfseXmlGZipB64'])
                ? gzdecode(base64_decode($body['nfseXmlGZipB64']))
                : null;
            return [
                'status' => 'autorizado',
                'chave'  => $body['chaveAcesso'] ?? null,
                'numero' => (string) $numero,
                'motivo' => 'NFS-e autorizada',
                'xml'    => $nfseXml,
            ];
        }

        return [
            'status' => 'rejeitado',
            'chave'  => null,
            'numero' => (string) $numero,
            'motivo' => $this->extrairErros($body, $resp['status']),
            'xml'    => null,
        ];
    }

    public function consultar(Emitente $emitente, ?Certificate $cert, string $identificador, int $ambiente): array
    {
        $resp = $this->request($cert, 'GET', '/nfse/' . rawurlencode($identificador), $ambiente, null, $this->leiaute($emitente, $ambiente));
        $body = json_decode($resp['body'], true) ?: [];
        $nfseXml = isset($body['nfseXmlGZipB64'])
            ? gzdecode(base64_decode($body['nfseXmlGZipB64']))
            : null;
        return [
            'chave'  => $identificador,
            'status' => $resp['status'] === 200 ? 'encontrada' : 'nao_encontrada',
            'motivo' => $resp['status'] === 200 ? 'OK' : $this->extrairErros($body, $resp['status']),
            'xml'    => $nfseXml,
        ];
    }

    public function cancelar(
        Emitente $emitente,
        ?Certificate $cert,
        string $identificador,
        string $justificativa,
        int $ambiente,
        array $extras = []
    ): array {
        // Cancelamento = EVENTO e101101 (pedido de registro de evento): monta o
        // pedRegEvento -> assina infPedReg -> gzip/base64 -> POST /nfse/{chave}/eventos.
        // No 1.02 a chave pode ter letras (CNPJ alfanumérico e o código aleatório de 4 posições).
        $chave = strtoupper(preg_replace('/[^A-Za-z0-9]/', '', $identificador) ?? '');
        if (!preg_match('/^[0-9]{9}[0-9A-Z]{14}[0-9]{22}[0-9A-Z]{4}[0-9]$/', $chave)) {
            throw new \InvalidArgumentException('Chave de acesso da NFS-e inválida (50 posições).');
        }
        // O evento segue o leiaute da NOTA (o serviço lê do XML guardado); sem isso, o do emitente.
        $leiaute = $ambiente === 1 && in_array($extras['leiaute_nota'] ?? '', ['1.00', '1.02'], true)
            ? $extras['leiaute_nota']
            : $this->leiaute($emitente, $ambiente);
        // cMotivo: 1 = erro na emissão, 2 = serviço não prestado, 9 = outros
        $cMotivo = (int) ($extras['codigo_motivo'] ?? 1);
        if (!in_array($cMotivo, [1, 2, 9], true)) {
            throw new \InvalidArgumentException('codigo_motivo inválido (1 erro na emissão, 2 serviço não prestado, 9 outros).');
        }

        $pedido = $this->montarPedidoCancelamento($emitente, $chave, $cMotivo, $justificativa, $ambiente, $leiaute);
        $assinado = $this->normalizarXml(Signer::sign($cert, $pedido, 'infPedReg', 'Id'));

        $resp = $this->request($cert, 'POST', '/nfse/' . $chave . '/eventos', $ambiente, [
            'pedidoRegistroEventoXmlGZipB64' => base64_encode(gzencode($assinado)),
        ]);
        $body = json_decode($resp['body'], true) ?: [];

        if ($resp['status'] === 201 || $resp['status'] === 200) {
            $eventoXml = isset($body['eventoXmlGZipB64'])
                ? gzdecode(base64_decode($body['eventoXmlGZipB64']))
                : null;
            return [
                'status' => 'cancelado',
                'chave'  => $chave,
                'motivo' => 'Cancelamento registrado',
                'xml'    => $eventoXml ?: $assinado,
            ];
        }

        return [
            'status' => 'rejeitado',
            'chave'  => $chave,
            'motivo' => $this->extrairErros($body, $resp['status']),
            'xml'    => null,
        ];
    }

    /**
     * Pedido de registro do evento de cancelamento (e101101).
     * ⚠️ VERIFICAR EM HOMOLOGAÇÃO: formato do Id ("PRE" + chave(50) + tpEvento(6)
     * + nPedRegEvento(3)) e nome do campo do JSON (pedidoRegistroEventoXmlGZipB64).
     */
    private function montarPedidoCancelamento(Emitente $e, string $chave, int $cMotivo, string $justificativa, int $ambiente, string $leiaute = '1.00'): string
    {
        $id = 'PRE' . $chave . '101101'; // 14/12/2026: o esquema nacional não aceita o nPedRegEvento no Id
        $xMotivo = htmlspecialchars(mb_substr(trim($justificativa), 0, 255), ENT_XML1);

        return <<<XML
<?xml version="1.0" encoding="UTF-8"?>
<pedRegEvento xmlns="http://www.sped.fazenda.gov.br/nfse" versao="{$leiaute}">
  <infPedReg Id="{$id}">
    <tpAmb>{$ambiente}</tpAmb>
    <verAplic>emissor-fiscal-1.0</verAplic>
    <dhEvento>{$this->agora()}</dhEvento>
    <CNPJAutor>{$e->cnpj}</CNPJAutor>
    <chNFSe>{$chave}</chNFSe>
    <e101101>
      <xDesc>Cancelamento de NFS-e</xDesc>
      <cMotivo>{$cMotivo}</cMotivo>
      <xMotivo>{$xMotivo}</xMotivo>
    </e101101>
  </infPedReg>
</pedRegEvento>
XML;
    }

    // ------------------------------------------------------------------

    private function montarDPS(
        Emitente $e,
        array $p,
        int $ambiente,
        int $numero,
        int $serie,
        string $leiaute = '1.00'
    ): string {
        $serv = $p['servico'] ?? [];
        $toma = $p['tomador'] ?? [];
        $cLocEmi = $e->cMun;
        $cLocPrest = (string) ($serv['codigo_municipio_prestacao'] ?? $cLocEmi);

        $valor = number_format((float) ($serv['valor'] ?? 0), 2, '.', '');
        $issRetido = !empty($serv['iss_retido']) ? 2 : 1; // 1=não retido, 2=retido pelo tomador
        $cTribNac = $this->soDigitos((string) ($serv['item_lista_servico'] ?? '')); // ex.: 010701
        $descServ = htmlspecialchars((string) ($serv['descricao'] ?? ''), ENT_XML1);
        // NBS (opcional no leiaute 1.00/1.01): 9 dígitos, depois de xDescServ. Sem ela (ou inválida) a tag não vai.
        $nbs = $this->soDigitos((string) ($serv['nbs'] ?? ''));
        $tagNbs = strlen($nbs) === 9 ? "\n        <cNBS>{$nbs}</cNBS>" : '';

        // no 1.02 a NBS vem ANTES da descrição; no 1.00, depois
        $tagDesc = "<xDescServ>{$descServ}</xDescServ>";
        $tagServ = $leiaute === '1.02' && $tagNbs !== '' ? "<cNBS>{$nbs}</cNBS>\n        {$tagDesc}" : $tagDesc . $tagNbs;

        // Informações complementares (opcional, até 2000): o leiaute não aceita quebra de linha aqui. Sem texto a tag não vai.
        $infCompl = $this->textoNacional((string) ($serv['informacoes_complementares'] ?? ''), 2000);
        $tagInfCompl = $infCompl !== '' ? "\n      <infoCompl><xInfComp>{$infCompl}</xInfComp></infoCompl>" : '';

        // opSimpNac: 1=Não optante, 2=MEI, 3=ME/EPP
        $opSimpNac = match ($e->crt) {
            4 => 2,       // MEI
            1, 2 => 3,    // Simples ME/EPP
            default => 1, // Normal
        };
        // regApTribSN obrigatório para optante ME/EPP (opSimpNac=3).
        // 1 = tributos federais e municipal pelo SN (regime padrão)
        $tagRegApSN = $opSimpNac === 3 ? '<regApTribSN>1</regApTribSN>' : '';
        // totTrib é obrigatório. Normal usa indTotTrib; Simples/MEI usa pTotTribSN
        // (percentual aproximado de tributos do SN; E0712 proíbe indTotTrib p/ ME/EPP).
        if ($opSimpNac === 1) {
            // Não optante (Lucro Presumido/Real): E0713 proíbe indTotTrib e pTotTribSN;
            // informa os percentuais aproximados (Lei 12.741) federal, estadual e municipal.
            $pct = fn (string $k) => number_format((float) ($serv[$k] ?? 0), 2, '.', '');
            $tagTotTrib = '<totTrib><pTotTrib>'
                . "<pTotTribFed>{$pct('pct_tributos_fed')}</pTotTribFed>"
                . "<pTotTribEst>{$pct('pct_tributos_est')}</pTotTribEst>"
                . "<pTotTribMun>{$pct('pct_tributos_mun')}</pTotTribMun>"
                . '</pTotTrib></totTrib>';
        } elseif ($opSimpNac === 2 && $leiaute === '1.02') {
            $tagTotTrib = '<totTrib><indTotTrib>0</indTotTrib></totTrib>'; // MEI não pode informar pTotTribSN (E0710)
        } else {
            $pSN = number_format((float) ($serv['pct_tributos_sn'] ?? 0), 2, '.', '');
            $tagTotTrib = "<totTrib><pTotTribSN>{$pSN}</pTotTribSN></totTrib>";
        }

        // Id do infDPS: "DPS" + cLocEmi(7) + tpInsc(1=CNPJ) + Insc(14) + serie(5) + nDPS(15)
        $id = 'DPS'
            . str_pad($cLocEmi, 7, '0', STR_PAD_LEFT)
            . '2'
            . str_pad($e->cnpj, 14, '0', STR_PAD_LEFT)
            . str_pad((string) $serie, 5, '0', STR_PAD_LEFT)
            . str_pad((string) $numero, 15, '0', STR_PAD_LEFT);

        $tomadorTag = $this->montarTomador($toma, $ambiente);

        // Inscrição municipal do prestador: só quando o emitente pede (`nfse_im`). O município com cadastro no
        // CNC exige (E0116); sem cadastro, a Sefin recusa se for informada (E0120).
        $im = htmlspecialchars(trim($e->nfseIm), ENT_XML1);
        $tagIm = $im !== '' ? "\n      <IM>{$im}</IM>" : '';

        // Leiaute 1.02 (NT 009): finalidade 0 = nota regular; indDest 0 = o destinatário é o próprio tomador.
        // No 1.00 nenhuma destas tags vai e a DPS é idêntica à de sempre.
        $ibscbs = $this->grupoIbsCbs($serv, $leiaute, $tagNbs !== '');
        $tagFin = $leiaute === '1.02' ? "\n    <finNFSe>0</finNFSe>" : '';
        $tagIndDest = $leiaute === '1.02' ? "\n    <indDest>0</indDest>" : '';

        return <<<XML
<?xml version="1.0" encoding="UTF-8"?>
<DPS xmlns="http://www.sped.fazenda.gov.br/nfse" versao="{$leiaute}">
  <infDPS Id="{$id}">
    <tpAmb>{$ambiente}</tpAmb>
    <dhEmi>{$this->agora()}</dhEmi>
    <verAplic>emissor-fiscal-1.0</verAplic>
    <serie>{$serie}</serie>
    <nDPS>{$numero}</nDPS>
    <dCompet>{$this->hoje()}</dCompet>
    <tpEmit>1</tpEmit>{$tagFin}
    <cLocEmi>{$cLocEmi}</cLocEmi>
    <prest>
      <CNPJ>{$e->cnpj}</CNPJ>{$tagIm}
      <regTrib>
        <opSimpNac>{$opSimpNac}</opSimpNac>
        {$tagRegApSN}
        <regEspTrib>0</regEspTrib>
      </regTrib>
    </prest>
    {$tomadorTag}{$tagIndDest}
    <serv>
      <locPrest><cLocPrestacao>{$cLocPrest}</cLocPrestacao></locPrest>
      <cServ>
        <cTribNac>{$cTribNac}</cTribNac>
        {$tagServ}
      </cServ>{$tagInfCompl}
    </serv>
    <valores>
      <vServPrest><vServ>{$valor}</vServ></vServPrest>
      <trib>
        <tribMun>
          <tribISSQN>1</tribISSQN>
          <tpRetISSQN>{$issRetido}</tpRetISSQN>
        </tribMun>
        {$tagTotTrib}
      </trib>
    </valores>{$ibscbs}
  </infDPS>
</DPS>
XML;
    }

    /**
     * Leiaute da DPS: '1.00' (o de sempre) ou '1.02' (NT 009), por emitente (`nfse_leiaute`).
     * O ambiente de testes do governo só aceita 1.02, então em homologação é sempre ele.
     */
    private function leiaute(Emitente $e, int $ambiente): string
    {
        return $ambiente !== 1 || $e->nfseLeiaute === '1.02' ? '1.02' : '1.00';
    }

    /**
     * Grupo IBS/CBS da DPS (opcional): `servico.ibscbs` = {cst, cclasstrib, cindop}. Os valores e as alíquotas
     * quem calcula é a Sefin. A classificação é decisão fiscal de quem emite: aqui nada é escolhido por padrão.
     */
    private function grupoIbsCbs(array $serv, string $leiaute, bool $temNbs): string
    {
        $i = $serv['ibscbs'] ?? null;
        if (!is_array($i) || $i === []) {
            return '';
        }
        if ($leiaute !== '1.02') {
            throw new \InvalidArgumentException('IBS/CBS na NFS-e só no leiaute 1.02 (ligue nfse_leiaute = 1.02 no emitente).');
        }
        $cst = $this->soDigitos((string) ($i['cst'] ?? ''));
        $class = $this->soDigitos((string) ($i['cclasstrib'] ?? ''));
        $indOp = $this->soDigitos((string) ($i['cindop'] ?? ''));
        if (strlen($cst) !== 3 || strlen($class) !== 6 || !str_starts_with($class, $cst)) {
            throw new \InvalidArgumentException('IBS/CBS: informe cst (3 dígitos) e cclasstrib (6 dígitos, começando pelo CST).');
        }
        if ($indOp !== '' && strlen($indOp) !== 6) {
            throw new \InvalidArgumentException('IBS/CBS: cindop deve ter 6 dígitos.');
        }
        if (!$temNbs) {
            throw new \InvalidArgumentException('IBS/CBS exige o código NBS do serviço (regra E0322).');
        }
        $tagIndOp = $indOp !== '' ? "\n      <cIndOp>{$indOp}</cIndOp>" : '';
        return <<<XML

    <IBSCBS>{$tagIndOp}
      <valores>
        <trib>
          <CST>{$cst}</CST>
          <cClassTrib>{$class}</cClassTrib>
        </trib>
      </valores>
    </IBSCBS>
XML;
    }

    private function montarTomador(array $toma, int $ambiente): string
    {
        if (empty($toma['cpf']) && empty($toma['cnpj'])) {
            return ''; // tomador não identificado
        }
        $doc = !empty($toma['cnpj'])
            ? '<CNPJ>' . $this->soDigitos($toma['cnpj']) . '</CNPJ>'
            : '<CPF>' . $this->soDigitos($toma['cpf']) . '</CPF>';
        $nome = htmlspecialchars((string) ($toma['nome'] ?? $toma['razao'] ?? ''), ENT_XML1);
        $email = !empty($toma['email'])
            ? '<email>' . htmlspecialchars($toma['email'], ENT_XML1) . '</email>'
            : '';

        return "<toma>{$doc}<xNome>{$nome}</xNome>{$this->enderecoTomador($toma)}{$email}</toma>";
    }

    /**
     * Endereço nacional do tomador (28/12/2026), opcional: só quem manda tomador.endereco tem a tag <end>.
     * No leiaute, cMun, CEP, xLgr, nro e xBairro são obrigatórios dentro do grupo: faltou um, o grupo não vai.
     */
    private function enderecoTomador(array $toma): string
    {
        $e = $toma['endereco'] ?? null;
        if (!is_array($e)) {
            return '';
        }
        $cMun = $this->soDigitos((string) ($e['codigo_municipio'] ?? ''));
        $cep = $this->soDigitos((string) ($e['cep'] ?? ''));
        $lgr = $this->textoNacional((string) ($e['logradouro'] ?? ''), 255);
        $nro = $this->textoNacional((string) ($e['numero'] ?? ''), 60);
        $cpl = $this->textoNacional((string) ($e['complemento'] ?? ''), 156);
        $bairro = $this->textoNacional((string) ($e['bairro'] ?? ''), 60);
        if (strlen($cMun) !== 7 || strlen($cep) !== 8 || $lgr === '' || $nro === '' || $bairro === '') {
            return '';
        }
        return "<end><endNac><cMun>{$cMun}</cMun><CEP>{$cep}</CEP></endNac><xLgr>{$lgr}</xLgr><nro>{$nro}</nro>"
            . ($cpl !== '' ? "<xCpl>{$cpl}</xCpl>" : '')
            . "<xBairro>{$bairro}</xBairro></end>";
    }

    /** Texto no padrão TSString do leiaute nacional: uma linha só, caracteres até U+00FF, sem espaço nas pontas; já escapado para XML. */
    private function textoNacional(string $v, int $max): string
    {
        $v = strtr($v, ['–' => '-', '—' => '-', '•' => '-', '“' => '"', '”' => '"', '‘' => "'", '’' => "'", '…' => '...', "\u{00A0}" => ' ']);
        $v = preg_replace('/[^\x{0020}-\x{007E}\x{00A1}-\x{00FF}]/u', ' ', $v) ?? '';
        $v = trim(preg_replace('/\s+/u', ' ', $v) ?? '');
        return htmlspecialchars(trim(mb_substr($v, 0, $max)), ENT_XML1);
    }

    /**
     * Requisição REST com o certificado do emitente como certificado de cliente (mTLS).
     * @return array{status:int,body:string}
     */
    private function request(Certificate $cert, string $metodo, string $caminho, int $ambiente, ?array $json = null, string $leiaute = '1.00'): array
    {
        $base = $ambiente !== 1 ? self::BASE_HOMOLOG : ($leiaute === '1.02' ? self::BASE_PRODUCAO_102 : self::BASE_PRODUCAO);

        // Escreve cert + chave privada em PEM temporário para o mTLS do cURL.
        $pem = tempnam(sys_get_temp_dir(), 'nfse_') . '.pem';
        file_put_contents($pem, $cert->privateKey . "\n" . $cert->publicKey);
        @chmod($pem, 0600);

        try {
            $ch = curl_init($base . $caminho);
            $headers = ['Accept: application/json'];
            $opts = [
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_CUSTOMREQUEST  => $metodo,
                CURLOPT_SSLCERT        => $pem,
                CURLOPT_SSLKEY         => $pem,
                CURLOPT_TIMEOUT        => 60,
            ];
            if ($json !== null) {
                $headers[] = 'Content-Type: application/json';
                $opts[CURLOPT_POSTFIELDS] = json_encode($json);
            }
            $opts[CURLOPT_HTTPHEADER] = $headers;
            curl_setopt_array($ch, $opts);

            // 23/12/2026: tudo que vai à Receita fica registrado (pedido antes, resposta depois)
            $rotulo = 'nfse' . preg_replace('/[^A-Za-z0-9]+/', '-', $caminho);
            if ($metodo !== 'GET') {
                \App\Support\RegistroEnvios::enviado($rotulo, (string) ($opts[CURLOPT_POSTFIELDS] ?? ''));
            }
            $body = curl_exec($ch);
            if ($body === false) {
                $erro = new \RuntimeException('Falha na comunicação com o ambiente nacional: ' . curl_error($ch));
                if ($metodo !== 'GET') {
                    \App\Support\RegistroEnvios::semResposta($rotulo, $erro);
                }
                throw $erro;
            }
            $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
            curl_close($ch);
            if ($metodo !== 'GET') {
                \App\Support\RegistroEnvios::resposta($rotulo, "HTTP {$status}\n" . (string) $body);
            }
            return ['status' => $status, 'body' => (string) $body];
        } finally {
            @unlink($pem);
        }
    }

    private function extrairErros(array $body, int $status): string
    {
        if (!empty($body['erro']) && is_array($body['erro']) && array_is_list($body['erro'])) {
            $body['erros'] = $body['erro']; // eventos (cancelamento) respondem "erro" como lista
        }
        if (!empty($body['erros']) && is_array($body['erros'])) {
            $msgs = array_map(function ($e) {
                $cod = $e['Codigo'] ?? $e['codigo'] ?? '';
                $desc = $e['Descricao'] ?? $e['descricao'] ?? $e['mensagem'] ?? '';
                $compl = $e['Complemento'] ?? $e['complemento'] ?? '';
                return trim("{$cod} {$desc} {$compl}");
            }, $body['erros']);
            return implode(' | ', $msgs);
        }
        if (!empty($body['erro']) && is_array($body['erro'])) {
            $e = $body['erro'];
            $t = trim(($e['codigo'] ?? $e['Codigo'] ?? '') . ' ' . ($e['descricao'] ?? $e['Descricao'] ?? '') . ' ' . ($e['complemento'] ?? $e['Complemento'] ?? ''));
            if ($t !== '') return $t;
        }
        return $body['message'] ?? $body['mensagem'] ?? ("HTTP {$status} " . mb_substr(json_encode($body, JSON_UNESCAPED_UNICODE), 0, 400));
    }

    /** Garante declaração XML com encoding UTF-8 e remove BOM (exigência da ADN). */
    private function normalizarXml(string $xml): string
    {
        $xml = preg_replace('/^\xEF\xBB\xBF/', '', $xml);
        if (preg_match('/<\?xml[^>]*\?>/', $xml)) {
            $xml = preg_replace('/<\?xml[^>]*\?>/', '<?xml version="1.0" encoding="UTF-8"?>', $xml, 1);
        } else {
            $xml = '<?xml version="1.0" encoding="UTF-8"?>' . $xml;
        }
        return $xml;
    }

    private function soDigitos(?string $v): string
    {
        return preg_replace('/\D/', '', (string) $v) ?? '';
    }

    private function agora(): string
    {
        // Fuso de Brasília + folga de 15s para absorver diferença de relógio
        // (a ADN rejeita dhEmi posterior ao processamento — E0008).
        $dt = new \DateTime('now', new \DateTimeZone('America/Sao_Paulo'));
        $dt->modify('-15 seconds');
        return $dt->format('Y-m-d\TH:i:sP');
    }

    private function hoje(): string
    {
        return (new \DateTime('now', new \DateTimeZone('America/Sao_Paulo')))->format('Y-m-d');
    }
}
