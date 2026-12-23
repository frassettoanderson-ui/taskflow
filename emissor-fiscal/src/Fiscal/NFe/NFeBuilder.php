<?php

declare(strict_types=1);

namespace App\Fiscal\NFe;

use NFePHP\NFe\Make;

/**
 * Monta o XML de uma NF-e modelo 55 a partir de um payload normalizado.
 *
 * Cobre o caso mais comum (venda de mercadoria, Simples Nacional ou Regime
 * Normal com ICMS/PIS/COFINS básicos). Cenários especiais — ST, IPI,
 * exportação, importação, combustível — são pontos de extensão marcados
 * com TODO e devem ser adicionados conforme a necessidade real do cliente.
 */
final class NFeBuilder
{
    public function __construct(
        private array $emitente,
        private int $ambiente,
        private int $serie
    ) {}

    /**
     * @return array{make:Make,chave:string,numero:int}
     */
    public function montar(array $p, int $numero): array
    {
        $this->validar($p);

        // PL_010 = leiaute da NT 2025.002 (Reforma Tributária): traz o grupo IBS/CBS.
        $make = new Make('PL_010_V1.30');
        $uf = $this->emitente['UF'];
        $cMun = $this->emitente['cMun'];
        $dhEmi = date('Y-m-d\TH:i:sP');

        // ------- infNFe (inicializa o nó raiz) -------
        $infNFe = new \stdClass();
        $infNFe->versao = '4.00';
        $make->taginfNFe($infNFe);

        // ------- ide -------
        // tipo_operacao: 0 = entrada, 1 = saída (padrão). finalidade: 1 normal (padrão),
        // 2 complementar, 3 ajuste, 4 devolução. Ex.: devolução de venda a consumidor =
        // entrada (0) + finalidade 4 + "referencias" com a chave da NFC-e/NF-e original.
        $tpNF = (int) ($p['tipo_operacao'] ?? 1);
        $finNFe = (int) ($p['finalidade'] ?? 1);
        $cNF = str_pad((string) random_int(0, 99999999), 8, '0', STR_PAD_LEFT);
        $ide = new \stdClass();
        $ide->cUF = $this->codigoUF($uf);
        $ide->cNF = $cNF;
        $ide->natOp = $p['natureza_operacao'] ?? ($finNFe === 4 ? 'Devolucao de venda' : 'Venda de mercadoria');
        $ide->mod = 55;
        $ide->serie = $this->serie;
        $ide->nNF = $numero;
        $ide->dhEmi = $dhEmi;
        $ide->tpNF = $tpNF;
        $ide->idDest = $this->idDest($uf, $p);
        $ide->cMunFG = $cMun;
        $ide->tpImp = 1;            // DANFE normal retrato
        $ide->tpEmis = 1;          // emissão normal
        $ide->tpAmb = $this->ambiente;
        $ide->finNFe = $finNFe;
        $ide->indFinal = ($p['consumidor_final'] ?? true) ? 1 : 0;
        // indPres: 1 presencial (padrão), 2 internet (loja online), 4 entrega a domicílio, 9 outros
        $ide->indPres = (int) ($p['presenca'] ?? 1);
        // NT 2020.006: venda não presencial (2 internet, 3 teleatendimento, 4 entrega, 9 outros) exige indIntermed
        // (0 = site/plataforma própria, sem intermediador; 1 = marketplace, que exige o grupo infIntermed). Senão: rejeição 434.
        if (in_array($ide->indPres, [2, 3, 4, 9], true)) {
            $ide->indIntermed = (int) ($p['intermediador'] ?? 0);
        }
        $ide->procEmi = 0;
        $ide->verProc = 'emissor-fiscal-1.0';
        $make->tagide($ide);

        // Documentos referenciados (ex.: NFC-e substituída por esta NF-e)
        foreach (($p['referencias'] ?? []) as $refChave) {
            $ref = new \stdClass();
            $ref->refNFe = preg_replace('/\D/', '', (string) $refChave);
            $make->tagrefNFe($ref);
        }

        // ------- emit -------
        $emit = new \stdClass();
        $emit->CNPJ = $this->emitente['CNPJ'];
        $emit->xNome = $this->emitente['xNome'];
        $emit->xFant = $this->emitente['xFant'] ?: null;
        $emit->IE = $this->emitente['IE'];
        $emit->IM = $this->emitente['IM'] ?: null;
        $emit->CRT = $this->emitente['CRT'];
        $make->tagemit($emit);

        $enderEmit = new \stdClass();
        $enderEmit->xLgr = $this->emitente['xLgr'];
        $enderEmit->nro = $this->emitente['nro'];
        $enderEmit->xBairro = $this->emitente['xBairro'];
        $enderEmit->cMun = $cMun;
        $enderEmit->xMun = $this->emitente['xMun'];
        $enderEmit->UF = $uf;
        $enderEmit->CEP = $this->soDigitos($this->emitente['CEP']);
        $enderEmit->cPais = '1058';
        $enderEmit->xPais = 'BRASIL';
        $enderEmit->fone = $this->soDigitos($this->emitente['fone']) ?: null;
        $make->tagenderEmit($enderEmit);

        // ------- dest -------
        $d = $p['destinatario'];
        $dest = new \stdClass();
        if (!empty($d['cnpj'])) {
            $dest->CNPJ = $this->soDigitos($d['cnpj']);
        } elseif (!empty($d['cpf'])) {
            $dest->CPF = $this->soDigitos($d['cpf']);
        } else {
            $dest->idEstrangeiro = $d['id_estrangeiro'] ?? '';
        }
        $dest->xNome = $this->ambiente === 2
            ? 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL'
            : ($d['nome'] ?? 'CONSUMIDOR');
        // indIEDest: 1=contribuinte, 2=isento, 9=não contribuinte
        $dest->indIEDest = !empty($d['ie']) ? 1 : (!empty($d['cnpj']) ? 2 : 9);
        $dest->IE = !empty($d['ie']) ? $this->soDigitos($d['ie']) : null;
        $dest->email = $d['email'] ?? null;
        $make->tagdest($dest);

        if (!empty($d['endereco'])) {
            $e = $d['endereco'];
            $enderDest = new \stdClass();
            $enderDest->xLgr = $e['logradouro'] ?? 'NAO INFORMADO';
            $enderDest->nro = $e['numero'] ?? 'S/N';
            $enderDest->xCpl = !empty($e['complemento']) ? $e['complemento'] : null;
            $enderDest->xBairro = $e['bairro'] ?? 'NAO INFORMADO';
            $enderDest->cMun = $e['municipio_cod'] ?? $cMun;
            $enderDest->xMun = $e['municipio_nome'] ?? '';
            $enderDest->UF = $e['uf'] ?? $uf;
            $enderDest->CEP = $this->soDigitos($e['cep'] ?? '');
            $enderDest->cPais = '1058';
            $enderDest->xPais = 'BRASIL';
            // Destinatário no exterior (ex.: fornecedor da NF-e de importação): UF EX, município 9999999,
            // país do código BACEN (pais_cod / pais_nome) e sem CEP.
            if (($e['uf'] ?? '') === 'EX') {
                $enderDest->cMun = '9999999';
                $enderDest->xMun = 'EXTERIOR';
                $enderDest->CEP = null;
                $enderDest->cPais = (string) ($e['pais_cod'] ?? '');
                $enderDest->xPais = (string) ($e['pais_nome'] ?? '');
            }
            $make->tagenderDest($enderDest);
        }

        // ------- itens -------
        $totalProd = 0.0;
        $somaBcIcms = 0.0;
        $somaIcms = 0.0;
        $somaPis = 0.0;
        $somaCofins = 0.0;
        $somaBcSt = 0.0;
        $somaSt = 0.0;
        $somaIpiDevol = 0.0;
        $somaII = 0.0;
        $somaIpi = 0.0;
        $somaDifal = ['vICMSUFDest' => 0.0, 'vFCPUFDest' => 0.0];
        $somaAcess = ['vFrete' => 0.0, 'vSeg' => 0.0, 'vDesc' => 0.0, 'vOutro' => 0.0];
        foreach (array_values($p['itens']) as $i => $item) {
            $n = $i + 1;
            $qtd = (float) $item['quantidade'];
            $vun = (float) $item['valor_unitario'];
            $vprod = isset($item['valor_total'])
                ? (float) $item['valor_total']
                : round($qtd * $vun, 2);
            $totalProd += $vprod;

            $prod = new \stdClass();
            $prod->item = $n;
            $prod->cProd = (string) ($item['codigo'] ?? $n);
            $prod->cEAN = $item['ean'] ?? 'SEM GTIN';
            $prod->xProd = $this->ambiente === 2
                ? 'NOTA FISCAL EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL'
                : $item['descricao'];
            $prod->NCM = $this->soDigitos($item['ncm']);
            $prod->CEST = !empty($item['cest']) ? $this->soDigitos($item['cest']) : null;
            $prod->CFOP = (string) $item['cfop'];
            $prod->uCom = $item['unidade'] ?? 'UN';
            $prod->qCom = number_format($qtd, 4, '.', '');
            $prod->vUnCom = number_format($vun, 10, '.', '');
            $prod->vProd = number_format($vprod, 2, '.', '');
            $prod->cEANTrib = $prod->cEAN;
            $prod->uTrib = $prod->uCom;
            $prod->qTrib = $prod->qCom;
            $prod->vUnTrib = $prod->vUnCom;
            $prod->indTot = 1;
            // Código de benefício fiscal da UF (ex.: SC830015 no diferimento do TTD de SC)
            if (!empty($item['cbenef'])) {
                $prod->cBenef = (string) $item['cbenef'];
            }
            // Frete, seguro, desconto e outras despesas do item (ex.: devolução repete os da compra)
            foreach (['vFrete' => 'valor_frete', 'vSeg' => 'valor_seguro', 'vDesc' => 'valor_desconto', 'vOutro' => 'valor_outros'] as $tagXml => $campo) {
                $v = round((float) ($item[$campo] ?? 0), 2);
                if ($v > 0) {
                    $prod->{$tagXml} = number_format($v, 2, '.', '');
                    $somaAcess[$tagXml] += $v;
                }
            }
            $make->tagprod($prod);

            // Importação (CFOP 3xxx): declaração de importação (DI ou DUIMP no nDI) + adições do item.
            // importacao = {numero, data, local, uf, data_desembaraco, via_transporte, afrmm?, intermedio?,
            //   cnpj_adquirente?, uf_terceiro?, exportador, adicoes:[{numero, sequencial, fabricante, desconto?}]}
            if (!empty($item['importacao'])) {
                $di = $item['importacao'];
                $tDi = new \stdClass();
                $tDi->item = $n;
                $tDi->nDI = (string) $di['numero'];
                $tDi->dDI = (string) $di['data'];
                $tDi->xLocDesemb = (string) $di['local'];
                $tDi->UFDesemb = strtoupper((string) $di['uf']);
                $tDi->dDesemb = (string) ($di['data_desembaraco'] ?? $di['data']);
                $tDi->tpViaTransp = (int) ($di['via_transporte'] ?? 1);
                if ((int) $tDi->tpViaTransp === 1) {
                    $tDi->vAFRMM = number_format((float) ($di['afrmm'] ?? 0), 2, '.', '');
                }
                $tDi->tpIntermedio = (int) ($di['intermedio'] ?? 1);
                if (!empty($di['cnpj_adquirente'])) {
                    $tDi->CNPJ = $this->soDigitos($di['cnpj_adquirente']);
                    $tDi->UFTerceiro = !empty($di['uf_terceiro']) ? strtoupper((string) $di['uf_terceiro']) : null;
                }
                $tDi->cExportador = (string) ($di['exportador'] ?? '');
                $make->tagDI($tDi);
                foreach (($di['adicoes'] ?? [['numero' => 1, 'sequencial' => 1]]) as $ad) {
                    $adi = new \stdClass();
                    $adi->item = $n;
                    $adi->nDI = $tDi->nDI;
                    $adi->nAdicao = (int) ($ad['numero'] ?? 1);
                    $adi->nSeqAdic = (int) ($ad['sequencial'] ?? 1);
                    $adi->cFabricante = (string) ($ad['fabricante'] ?? $tDi->cExportador);
                    $adi->vDescDI = (float) ($ad['desconto'] ?? 0) > 0 ? number_format((float) $ad['desconto'], 2, '.', '') : null;
                    $make->tagadi($adi);
                }
            }

            $imposto = new \stdClass();
            $imposto->item = $n;
            $make->tagimposto($imposto);

            $totItem = $this->montarImpostos($make, $n, $item, $vprod);
            $somaBcIcms += $totItem['vBC'];
            $somaIcms += $totItem['vICMS'];
            $somaPis += $totItem['vPIS'] ?? 0.0;
            $somaCofins += $totItem['vCOFINS'] ?? 0.0;
            $somaBcSt += $totItem['vBCST'];
            $somaSt += $totItem['vST'];
            $somaIpiDevol += $totItem['vIPIDevol'];
            $somaII += $totItem['vII'] ?? 0.0;
            $somaIpi += $totItem['vIPI'] ?? 0.0;

            // DIFAL — venda interestadual a consumidor final não contribuinte (EC 87/2015):
            // difal = {bc, aliquota_interna (UF destino), aliquota_interestadual (4/7/12), fcp?}. Partilha 100% destino.
            if (!empty($item['difal'])) {
                $df = $item['difal'];
                $bcD = round((float) $df['bc'], 2);
                $pInt = (float) $df['aliquota_interna'];
                $pInter = (float) $df['aliquota_interestadual'];
                $pFcp = (float) ($df['fcp'] ?? 0);
                $vDifal = round(max(0, $bcD * ($pInt - $pInter) / 100), 2);
                $vFcp = round($bcD * $pFcp / 100, 2);
                $uf = new \stdClass();
                $uf->item = $n;
                $uf->vBCUFDest = number_format($bcD, 2, '.', '');
                $uf->vBCFCPUFDest = number_format($bcD, 2, '.', '');
                $uf->pFCPUFDest = number_format($pFcp, 4, '.', '');
                $uf->pICMSUFDest = number_format($pInt, 4, '.', '');
                $uf->pICMSInter = number_format($pInter, 2, '.', '');
                $uf->pICMSInterPart = '100.0000';
                $uf->vFCPUFDest = number_format($vFcp, 2, '.', '');
                $uf->vICMSUFDest = number_format($vDifal, 2, '.', '');
                $uf->vICMSUFRemet = '0.00';
                $make->tagICMSUFDest($uf);
                $somaDifal['vICMSUFDest'] += $vDifal;
                $somaDifal['vFCPUFDest'] += $vFcp;
            }
        }

        // ------- totais -------
        $icmsTot = new \stdClass();
        $icmsTot->vBC = number_format($somaBcIcms, 2, '.', '');
        $icmsTot->vICMS = number_format($somaIcms, 2, '.', '');
        $icmsTot->vICMSDeson = '0.00';
        $icmsTot->vFCPUFDest = number_format($somaDifal['vFCPUFDest'], 2, '.', '');
        $icmsTot->vICMSUFDest = number_format($somaDifal['vICMSUFDest'], 2, '.', '');
        $icmsTot->vICMSUFRemet = '0.00';
        $icmsTot->vFCP = '0.00';
        $icmsTot->vBCST = number_format($somaBcSt, 2, '.', '');
        $icmsTot->vST = number_format($somaSt, 2, '.', '');
        $icmsTot->vFCPST = '0.00';
        $icmsTot->vFCPSTRet = '0.00';
        $icmsTot->vProd = number_format($totalProd, 2, '.', '');
        $icmsTot->vFrete = number_format($somaAcess['vFrete'], 2, '.', '');
        $icmsTot->vSeg = number_format($somaAcess['vSeg'], 2, '.', '');
        $icmsTot->vDesc = number_format($somaAcess['vDesc'], 2, '.', '');
        $icmsTot->vII = number_format($somaII, 2, '.', '');
        $icmsTot->vIPI = number_format($somaIpi, 2, '.', '');
        $icmsTot->vIPIDevol = number_format($somaIpiDevol, 2, '.', '');
        $icmsTot->vPIS = number_format($somaPis, 2, '.', '');
        $icmsTot->vCOFINS = number_format($somaCofins, 2, '.', '');
        $icmsTot->vOutro = number_format($somaAcess['vOutro'], 2, '.', '');
        // vNF = produtos − desconto + frete + seguro + outras + ICMS-ST destacado + II + IPI + IPI devolvido
        $vNF = $totalProd - $somaAcess['vDesc'] + $somaAcess['vFrete'] + $somaAcess['vSeg'] + $somaAcess['vOutro'] + $somaSt
            + $somaII + $somaIpi + $somaIpiDevol;
        $icmsTot->vNF = number_format($vNF, 2, '.', '');
        $make->tagICMSTot($icmsTot);

        // ------- transporte -------
        $transp = new \stdClass();
        // 0 = por conta do remetente (CIF: loja cobra/contrata o frete), 9 = sem transporte
        $transp->modFrete = $p['modalidade_frete'] ?? ($somaAcess['vFrete'] > 0 ? 0 : 9);
        $make->tagtransp($transp);

        // ------- pagamento -------
        $pag = new \stdClass();
        $make->tagpag($pag);
        $detPag = new \stdClass();
        if (in_array($finNFe, [3, 4], true) || (string) ($p['pagamento']['forma'] ?? '') === '90') {
            // Ajuste e devolução não têm pagamento: tPag 90 com valor zero (exigência do leiaute).
            $detPag->tPag = '90';
            $detPag->vPag = '0.00';
        } else {
            $detPag->indPag = 0;
            $detPag->tPag = (string) ($p['pagamento']['forma'] ?? '01'); // 01 dinheiro, 03 crédito, 04 débito, 17 Pix
            $detPag->vPag = number_format($vNF, 2, '.', '');
            // 99 = outros: o leiaute exige a descrição do meio de pagamento (xPag)
            if ($detPag->tPag === '99') {
                $detPag->xPag = (string) ($p['pagamento']['descricao'] ?? 'Outros');
            }
            // cartão / Pix sem TEF integrado: grupo card com tpIntegra=2 (rejeição 391)
            if (in_array($detPag->tPag, ['03', '04', '10', '11', '12', '13', '17'], true)) {
                $detPag->tpIntegra = 2;
            }
        }
        $make->tagdetPag($detPag);

        // ------- info adicional -------
        if (!empty($p['informacoes_adicionais'])) {
            $infAdic = new \stdClass();
            $infAdic->infCpl = $p['informacoes_adicionais'];
            $make->taginfAdic($infAdic);
        }

        // ------- responsável técnico (exigido por SC e outras UFs) -------
        $rt = $this->emitente['respTec'] ?? [];
        $respTec = new \stdClass();
        $respTec->CNPJ = $rt['CNPJ'] ?? '';
        $respTec->xContato = $rt['xContato'] ?? '';
        $respTec->email = $rt['email'] ?? '';
        $respTec->fone = $rt['fone'] ?? '';
        $make->taginfRespTec($respTec);

        $xml = $make->getXML();
        if (!$xml) {
            throw new \RuntimeException(
                'Erro ao montar NF-e: ' . implode(' | ', $make->getErrors())
            );
        }

        return ['make' => $make, 'chave' => $make->getChave(), 'numero' => $numero];
    }

    /**
     * @return array{vBC: float, vICMS: float, vBCST: float, vST: float, vIPIDevol: float} contribuição do item nos totais
     *
     * Campos opcionais do item (devolução de compra):
     *  - bc_icms / valor_icms: base e valor do ICMS próprio (padrão: base = valor do produto)
     *  - st: {modalidade (modBCST, padrão 4 = MVA), mva, bc, aliquota, valor} — CST 10/30/70/90
     *  - st_retido: {bc, aliquota, valor} — CST 60 (ICMS-ST retido anteriormente)
     *  - ipi_devolvido: {percentual, valor} — grupo impostoDevol
     */
    /** CST + base/alíquota/valor de PIS ou COFINS de um item. */
    private function pisCofins(array $it, string $qual, float $vprod): array
    {
        $cst = (string) ($it['cst_' . $qual] ?? '07');
        $aliq = isset($it['aliquota_' . $qual]) ? (float) $it['aliquota_' . $qual] : 0.0;
        $vprod = max(0.0, round($vprod - (float) ($it['valor_desconto'] ?? 0), 2)); // base = valor líquido do item
        // base informada (ex.: PIS/COFINS-importação sobre o valor aduaneiro, CST 50+): usa a base e o valor dados
        if (isset($it['bc_' . $qual]) && $aliq > 0) {
            $bc = round((float) $it['bc_' . $qual], 2);
            $v = isset($it['valor_' . $qual]) ? (float) $it['valor_' . $qual] : round($bc * $aliq / 100, 2);
            return ['cst' => $cst, 'vBC' => number_format($bc, 2, '.', ''), 'p' => number_format($aliq, 4, '.', ''),
                    'v' => number_format($v, 2, '.', '')];
        }
        if (in_array($cst, ['01', '02'], true) && $aliq > 0) {
            return ['cst' => $cst, 'vBC' => number_format($vprod, 2, '.', ''), 'p' => number_format($aliq, 4, '.', ''),
                    'v' => number_format(round($vprod * $aliq / 100, 2), 2, '.', '')];
        }
        return ['cst' => $cst, 'vBC' => '0.00', 'p' => '0.00', 'v' => '0.00'];
    }

    private function montarImpostos(Make $make, int $item, array $it, float $vprod): array
    {
        $origem = (string) ($it['origem'] ?? 0); // 0 = nacional
        $vprodF = number_format($vprod, 2, '.', '');
        $totIcms = ['vBC' => 0.0, 'vICMS' => 0.0, 'vBCST' => 0.0, 'vST' => 0.0, 'vIPIDevol' => 0.0, 'vII' => 0.0, 'vIPI' => 0.0];

        if ($this->emitente['CRT'] == 1) {
            // Simples Nacional -> ICMSSN
            $icms = new \stdClass();
            $icms->item = $item;
            $icms->orig = $origem;
            $icms->CSOSN = (string) ($it['csosn'] ?? '102'); // 102 = sem permissão de crédito
            $make->tagICMSSN($icms);
        } else {
            // Regime Normal -> ICMS 00 (tributado integralmente) por padrão
            $cst = (string) ($it['cst_icms'] ?? '00');
            $aliq = (float) ($it['aliquota_icms'] ?? 0);
            $tributa = !in_array($cst, ['30', '40', '41', '50', '60'], true) && $aliq > 0;
            $bc = isset($it['bc_icms']) ? (float) $it['bc_icms'] : $vprod;
            $vIcms = $tributa ? (isset($it['valor_icms']) ? (float) $it['valor_icms'] : round($bc * $aliq / 100, 2)) : 0.0;
            // CST 51 com diferimento: icms_dif = {pdif} (percentual diferido). ICMS da operação = base × alíquota;
            // diferido = operação × pDif; destacado = operação − diferido (100% = ICMS zerado)
            $dif = null;
            if ($cst === '51' && isset($it['icms_dif'])) {
                $pDif = (float) ($it['icms_dif']['pdif'] ?? 100);
                $vOp = round($bc * $aliq / 100, 2);
                $vDif = round($vOp * $pDif / 100, 2);
                $dif = ['pDif' => $pDif, 'vICMSOp' => $vOp, 'vICMSDif' => $vDif];
                $vIcms = round($vOp - $vDif, 2);
                $tributa = true;
            }

            $icms = new \stdClass();
            $icms->item = $item;
            $icms->orig = $origem;
            $icms->CST = $cst;
            $icms->modBC = 3;
            $icms->vBC = number_format($tributa ? $bc : $vprod, 2, '.', '');
            $icms->pICMS = number_format($aliq, 2, '.', '');
            $icms->vICMS = number_format($vIcms, 2, '.', '');
            if ($dif !== null) {
                $icms->vICMSOp = number_format($dif['vICMSOp'], 2, '.', '');
                $icms->pDif = number_format($dif['pDif'], 4, '.', '');
                $icms->vICMSDif = number_format($dif['vICMSDif'], 2, '.', '');
            }
            // ICMS-ST destacado (CST 10/30/70/90) — ex.: devolução de compra recebida com ST
            if (in_array($cst, ['10', '30', '70', '90'], true) && !empty($it['st'])) {
                $st = $it['st'];
                $icms->modBCST = (int) ($st['modalidade'] ?? 4);
                $icms->pMVAST = number_format((float) ($st['mva'] ?? 0), 2, '.', '');
                $icms->vBCST = number_format((float) ($st['bc'] ?? 0), 2, '.', '');
                $icms->pICMSST = number_format((float) ($st['aliquota'] ?? 0), 2, '.', '');
                $icms->vICMSST = number_format((float) ($st['valor'] ?? 0), 2, '.', '');
                $totIcms['vBCST'] = (float) ($st['bc'] ?? 0);
                $totIcms['vST'] = (float) ($st['valor'] ?? 0);
            }
            // ICMS-ST retido anteriormente (CST 60): informativo, não soma no total da nota
            if ($cst === '60' && !empty($it['st_retido'])) {
                $sr = $it['st_retido'];
                $icms->vBCSTRet = number_format((float) ($sr['bc'] ?? 0), 2, '.', '');
                $icms->pST = number_format((float) ($sr['aliquota'] ?? 0), 2, '.', '');
                $icms->vICMSSubstituto = '0.00';
                $icms->vICMSSTRet = number_format((float) ($sr['valor'] ?? 0), 2, '.', '');
            }
            $make->tagICMS($icms);
            if ($tributa) {
                $totIcms['vBC'] = $bc;
                $totIcms['vICMS'] = $vIcms;
            }

            // Reforma Tributária (NT 2025.002): Regime Normal destaca IBS/CBS desde 2026
            // (rejeição 1115 sem o grupo). Em 2026 é informativo: CBS 0,9% + IBS UF 0,1%.
            $pIbsUf = (float) ($it['aliquota_ibs_uf'] ?? 0.10);
            $pIbsMun = (float) ($it['aliquota_ibs_mun'] ?? 0.00);
            $pCbs = (float) ($it['aliquota_cbs'] ?? 0.90);
            $ibscbs = new \stdClass();
            $ibscbs->item = $item;
            $ibscbs->CST = (string) ($it['cst_ibscbs'] ?? '000');
            $ibscbs->cClassTrib = (string) ($it['classtrib'] ?? '000001');
            $ibscbs->vBC = $vprodF;
            $ibscbs->gIBSUF_pIBSUF = number_format($pIbsUf, 4, '.', '');
            $ibscbs->gIBSUF_vIBSUF = number_format(round($vprod * $pIbsUf / 100, 2), 2, '.', '');
            $ibscbs->gIBSMun_pIBSMun = number_format($pIbsMun, 4, '.', '');
            $ibscbs->gIBSMun_vIBSMun = number_format(round($vprod * $pIbsMun / 100, 2), 2, '.', '');
            $ibscbs->gCBS_pCBS = number_format($pCbs, 4, '.', '');
            $ibscbs->gCBS_vCBS = number_format(round($vprod * $pCbs / 100, 2), 2, '.', '');
            $make->tagIBSCBS($ibscbs);
        }

        // IPI (opcional): ipi = {cst, aliquota?, bc?, valor?, enquadramento?}. CST 00/49/50/99 tributa
        // (IPITrib); 01-05/51-55 não tributado (IPINT). Sem o campo, a nota sai sem grupo IPI, como antes.
        if (!empty($it['ipi'])) {
            $ip = $it['ipi'];
            $cstIpi = str_pad((string) ($ip['cst'] ?? '50'), 2, '0', STR_PAD_LEFT);
            $tagIpi = new \stdClass();
            $tagIpi->item = $item;
            $tagIpi->cEnq = (string) ($ip['enquadramento'] ?? '999');
            $tagIpi->CST = $cstIpi;
            if (in_array($cstIpi, ['00', '49', '50', '99'], true)) {
                $bcIpi = round((float) ($ip['bc'] ?? $vprod), 2);
                $pIpi = (float) ($ip['aliquota'] ?? 0);
                $vIpi = isset($ip['valor']) ? round((float) $ip['valor'], 2) : round($bcIpi * $pIpi / 100, 2);
                $tagIpi->vBC = number_format($bcIpi, 2, '.', '');
                $tagIpi->pIPI = number_format($pIpi, 4, '.', '');
                $tagIpi->vIPI = number_format($vIpi, 2, '.', '');
                $totIcms['vIPI'] = $vIpi;
            }
            $make->tagIPI($tagIpi);
        }

        // Imposto de importação (CFOP 3xxx): ii = {bc, despesas_aduaneiras?, valor, iof?}
        if (!empty($it['ii'])) {
            $iiD = $it['ii'];
            $tagII = new \stdClass();
            $tagII->item = $item;
            $tagII->vBC = number_format((float) ($iiD['bc'] ?? 0), 2, '.', '');
            $tagII->vDespAdu = number_format((float) ($iiD['despesas_aduaneiras'] ?? 0), 2, '.', '');
            $tagII->vII = number_format((float) ($iiD['valor'] ?? 0), 2, '.', '');
            $tagII->vIOF = number_format((float) ($iiD['iof'] ?? 0), 2, '.', '');
            $make->tagII($tagII);
            $totIcms['vII'] = round((float) ($iiD['valor'] ?? 0), 2);
        }

        // PIS/COFINS: regime cumulativo (Lucro Presumido) manda CST 01 + aliquota_pis/aliquota_cofins (0,65% / 3%)
        // sobre o valor liquido do item. Sem aliquota (ou CST sem tributacao), sai zerado como antes.
        $pv = $this->pisCofins($it, 'pis', $vprod);
        $pis = new \stdClass();
        $pis->item = $item;
        $pis->CST = $pv['cst'];
        $pis->vBC = $pv['vBC'];
        $pis->pPIS = $pv['p'];
        $pis->vPIS = $pv['v'];
        $make->tagPIS($pis);

        $cv = $this->pisCofins($it, 'cofins', $vprod);
        $cofins = new \stdClass();
        $cofins->item = $item;
        $cofins->CST = $cv['cst'];
        $cofins->vBC = $cv['vBC'];
        $cofins->pCOFINS = $cv['p'];
        $cofins->vCOFINS = $cv['v'];
        $make->tagCOFINS($cofins);
        $totIcms['vPIS'] = (float) $pv['v'];
        $totIcms['vCOFINS'] = (float) $cv['v'];

        // IPI devolvido (devolução de compra com IPI)
        if (!empty($it['ipi_devolvido']) && (float) ($it['ipi_devolvido']['valor'] ?? 0) > 0) {
            $dev = new \stdClass();
            $dev->item = $item;
            $dev->pDevol = number_format((float) ($it['ipi_devolvido']['percentual'] ?? 100), 2, '.', '');
            $dev->vIPIDevol = number_format((float) $it['ipi_devolvido']['valor'], 2, '.', '');
            $make->tagimpostoDevol($dev);
            $totIcms['vIPIDevol'] = (float) $it['ipi_devolvido']['valor'];
        }

        return $totIcms;
    }

    private function validar(array $p): void
    {
        if (empty($p['destinatario'])) {
            throw new \InvalidArgumentException('destinatario é obrigatório.');
        }
        if (empty($p['itens']) || !is_array($p['itens'])) {
            throw new \InvalidArgumentException('itens é obrigatório e deve ser uma lista.');
        }
        if ((int) ($p['finalidade'] ?? 1) === 4 && empty($p['referencias'])) {
            throw new \InvalidArgumentException('Nota de devolução (finalidade 4) exige "referencias" com a chave da nota original.');
        }
        if (!in_array((int) ($p['tipo_operacao'] ?? 1), [0, 1], true)) {
            throw new \InvalidArgumentException('tipo_operacao deve ser 0 (entrada) ou 1 (saída).');
        }
        foreach ($p['itens'] as $i => $it) {
            foreach (['descricao', 'ncm', 'cfop', 'quantidade', 'valor_unitario'] as $campo) {
                if (!isset($it[$campo]) || $it[$campo] === '') {
                    throw new \InvalidArgumentException("Item #{$i}: campo '{$campo}' é obrigatório.");
                }
            }
        }
    }

    private function idDest(string $ufEmit, array $p): int
    {
        $ufDest = $p['destinatario']['endereco']['uf'] ?? $ufEmit;
        if ($ufDest === 'EX') {
            return 3; // exterior
        }
        return $ufDest === $ufEmit ? 1 : 2; // 1=interna, 2=interestadual
    }

    private function soDigitos(?string $v): string
    {
        return preg_replace('/\D/', '', (string) $v) ?? '';
    }

    private function codigoUF(string $uf): int
    {
        $map = [
            'RO' => 11, 'AC' => 12, 'AM' => 13, 'RR' => 14, 'PA' => 15, 'AP' => 16,
            'TO' => 17, 'MA' => 21, 'PI' => 22, 'CE' => 23, 'RN' => 24, 'PB' => 25,
            'PE' => 26, 'AL' => 27, 'SE' => 28, 'BA' => 29, 'MG' => 31, 'ES' => 32,
            'RJ' => 33, 'SP' => 35, 'PR' => 41, 'SC' => 42, 'RS' => 43, 'MS' => 50,
            'MT' => 51, 'GO' => 52, 'DF' => 53,
        ];
        return $map[$uf] ?? throw new \InvalidArgumentException("UF inválida: {$uf}");
    }
}
