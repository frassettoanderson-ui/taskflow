<?php

declare(strict_types=1);

use App\Fiscal\NFe\NFeService;
use App\Fiscal\NFCe\NFCeService;
use App\Fiscal\SubstituicaoNFCe;
use App\Fiscal\CTe\CTeService;
use App\Fiscal\MDFe\MDFeService;
use App\Fiscal\NFSe\NFSeService;
use App\Fiscal\NFSe\ProviderRegistry;
use App\Fiscal\NFSe\Providers\PadraoNacionalProvider;
use App\Fiscal\NFSe\Providers\IpmAtendeNetProvider;
use App\Fiscal\NFSe\Danfse\DanfseRegistry;
use App\Fiscal\NFSe\Danfse\DanfseNacional;
use App\Fiscal\NFSe\Danfse\DanfseImbituba;
use App\Fiscal\NFSe\Danfse\DanfseOficial;
use App\Http\Request;
use App\Http\Response;
use App\Http\Router;
use App\Support\ApiKeys;
use App\Support\Config;
use App\Support\Contador;
use App\Support\EmitenteRepository;
use App\Support\XmlStore;
use App\Admin\EmitenteAdminService;
use App\Support\Procuradores;

$root = dirname(__DIR__);
require $root . '/vendor/autoload.php';

Config::boot($root);

$apiKeys = new ApiKeys($root);
$emitentes = new EmitenteRepository($root);
$store = new XmlStore($root);
$contador = new Contador($root);

// Registry de NFS-e: Padrão Nacional cobre a maioria; adaptadores municipais
// (ABRASF, São Paulo…) entram aqui conforme houver cliente real.
$nfseRegistry = new ProviderRegistry($root, new PadraoNacionalProvider(), new IpmAtendeNetProvider());

// Layouts de DANFSE por município (nacional é o padrão).
$danfseRegistry = new DanfseRegistry($root, new DanfseNacional(), new DanfseImbituba(), new DanfseOficial($root));

$req = new Request();
$router = new Router($apiKeys);

/**
 * Resolve o serviço de NF-e para o emitente pedido, checando o escopo do chamador.
 * O payload/consulta deve trazer "emitente": "<cnpj>".
 */
$nfeDoEmitente = static function (Request $req) use ($root, $emitentes, $store, $contador): NFeService {
    $cnpj = (string) ($req->body['emitente'] ?? '');
    if ($cnpj === '') {
        throw new InvalidArgumentException('Campo "emitente" (CNPJ) é obrigatório.');
    }
    if (!ApiKeys::podeEmitir($req->caller, $cnpj)) {
        Response::erro('Sua chave não tem permissão para emitir por este emitente.', 403);
    }
    $emit = $emitentes->buscar($cnpj);
    return new NFeService($root, $emit, $emit->ambienteEfetivo(Config::ambiente()), $store, $contador);
};

/** Idem, para NFC-e (modelo 65). */
$nfceDoEmitente = static function (Request $req) use ($root, $emitentes, $store, $contador): NFCeService {
    $cnpj = (string) ($req->body['emitente'] ?? '');
    if ($cnpj === '') {
        throw new InvalidArgumentException('Campo "emitente" (CNPJ) é obrigatório.');
    }
    if (!ApiKeys::podeEmitir($req->caller, $cnpj)) {
        Response::erro('Sua chave não tem permissão para emitir por este emitente.', 403);
    }
    $emit = $emitentes->buscar($cnpj);
    return new NFCeService($root, $emit, $emit->ambienteEfetivo(Config::ambiente()), $store, $contador);
};

/** Resolve o serviço de CT-e para o emitente pedido. */
$cteDoEmitente = static function (Request $req) use ($root, $emitentes, $store, $contador): CTeService {
    $cnpj = (string) ($req->body['emitente'] ?? '');
    if ($cnpj === '') {
        throw new InvalidArgumentException('Campo "emitente" (CNPJ) é obrigatório.');
    }
    if (!ApiKeys::podeEmitir($req->caller, $cnpj)) {
        Response::erro('Sua chave não tem permissão para emitir por este emitente.', 403);
    }
    $emit = $emitentes->buscar($cnpj);
    return new CTeService($root, $emit, $emit->ambienteEfetivo(Config::ambiente()), $store, $contador);
};

/** Resolve o serviço de MDF-e para o emitente pedido. */
$mdfeDoEmitente = static function (Request $req) use ($root, $emitentes, $store, $contador): MDFeService {
    $cnpj = (string) ($req->body['emitente'] ?? '');
    if ($cnpj === '') {
        throw new InvalidArgumentException('Campo "emitente" (CNPJ) é obrigatório.');
    }
    if (!ApiKeys::podeEmitir($req->caller, $cnpj)) {
        Response::erro('Sua chave não tem permissão para emitir por este emitente.', 403);
    }
    $emit = $emitentes->buscar($cnpj);
    return new MDFeService($root, $emit, $emit->ambienteEfetivo(Config::ambiente()), $store, $contador);
};

/** Idem, para NFS-e (escolhe o provider pelo município). */
$nfseDoEmitente = static function (Request $req) use ($root, $emitentes, $store, $contador, $nfseRegistry, $danfseRegistry): NFSeService {
    $cnpj = (string) ($req->body['emitente'] ?? '');
    if ($cnpj === '') {
        throw new InvalidArgumentException('Campo "emitente" (CNPJ) é obrigatório.');
    }
    if (!ApiKeys::podeEmitir($req->caller, $cnpj)) {
        Response::erro('Sua chave não tem permissão para emitir por este emitente.', 403);
    }
    $emit = $emitentes->buscar($cnpj);
    return new NFSeService($root, $emit, $emit->ambienteEfetivo(Config::ambiente()), $store, $contador, $nfseRegistry, $danfseRegistry);
};

// ---------------- rotas ----------------

/**
 * POST /v1/nfe/distribuicao/chave {emitente, chave, manifestar?} — baixa da SEFAZ (Ambiente Nacional)
 * o XML de uma NF-e emitida CONTRA o emitente (nota de compra). Se só vier o resumo, registra a
 * Ciência da Operação (210210) e tenta de novo. Não emite nada.
 */
/**
 * POST /v1/nfe/distribuicao/nsu {emitente, ultNSU} — lista as NF-e emitidas contra o emitente a partir
 * do NSU (0 = últimos 90 dias). Só consulta: NÃO registra ciência em nenhuma nota.
 */
$router->add('POST', '/v1/nfe/distribuicao/nsu', function (Request $req) use ($root, $emitentes) {
    $cnpj = preg_replace('/\D/', '', (string) ($req->body['emitente'] ?? ''));
    if ($cnpj === '') {
        Response::erro('Campo "emitente" (CNPJ) é obrigatório.', 400);
    }
    if (!ApiKeys::podeEmitir($req->caller, $cnpj)) {
        Response::erro('Sua chave não tem permissão para este emitente.', 403);
    }
    $emit = $emitentes->buscar($cnpj);
    $svc = new \App\Fiscal\NFe\DistribuicaoService($root, $emit, $emit->ambienteEfetivo(Config::ambiente()));
    Response::ok($svc->listarPorNsu(preg_replace('/\D/', '', (string) ($req->body['ultNSU'] ?? '0')) ?: '0'));
});

/**
 * POST /v1/gnre/difal {emitente, uf, valor, fcp?, vencimento?, nfe:{chave,numero,data_emissao},
 *   destinatario:{cpf|cnpj, nome, municipio_cod}, testes?} — gera a GNRE do DIFAL (receita 100102) pelo
 *   webservice do Portal GNRE e devolve código de barras, linha digitável e o PDF da guia.
 *   status: gerada | rejeitada | processando (consultar depois pelo recibo) | uf_sem_gnre (SP/ES: guia da própria SEFAZ).
 * POST /v1/gnre/consultar {emitente, recibo, testes?} — resultado de um lote ainda em processamento.
 */
$gnreDoEmitente = static function (Request $req) use ($root, $emitentes): \App\Fiscal\GNRE\GnreService {
    $cnpj = preg_replace('/\D/', '', (string) ($req->body['emitente'] ?? ''));
    if ($cnpj === '') {
        Response::erro('Campo "emitente" (CNPJ) é obrigatório.', 400);
    }
    if (!ApiKeys::podeEmitir($req->caller, $cnpj)) {
        Response::erro('Sua chave não tem permissão para este emitente.', 403);
    }
    $emit = $emitentes->buscar($cnpj);
    $amb = !empty($req->body['testes']) ? 2 : $emit->ambienteEfetivo(Config::ambiente());
    return new \App\Fiscal\GNRE\GnreService($root, $emit, $amb);
};
$router->add('POST', '/v1/gnre/difal', function (Request $req) use ($gnreDoEmitente) {
    $r = $gnreDoEmitente($req)->gerar($req->body);
    Response::json(['ok' => $r['status'] === 'gerada'] + $r, in_array($r['status'], ['gerada', 'processando', 'uf_sem_gnre'], true) ? 200 : 422);
});
$router->add('POST', '/v1/gnre/consultar', function (Request $req) use ($gnreDoEmitente) {
    $r = $gnreDoEmitente($req)->consultar((string) ($req->body['recibo'] ?? ''));
    Response::json(['ok' => $r['status'] === 'gerada'] + $r);
});

$router->add('POST', '/v1/nfe/distribuicao/chave', function (Request $req) use ($root, $emitentes) {
    $cnpj = preg_replace('/\D/', '', (string) ($req->body['emitente'] ?? ''));
    if ($cnpj === '') {
        Response::erro('Campo "emitente" (CNPJ) é obrigatório.', 400);
    }
    if (!ApiKeys::podeEmitir($req->caller, $cnpj)) {
        Response::erro('Sua chave não tem permissão para este emitente.', 403);
    }
    $emit = $emitentes->buscar($cnpj);
    $svc = new \App\Fiscal\NFe\DistribuicaoService($root, $emit, $emit->ambienteEfetivo(Config::ambiente()));
    $r = $svc->buscarPorChave((string) ($req->body['chave'] ?? ''), (bool) ($req->body['manifestar'] ?? true));
    Response::json(['ok' => $r['status'] === 'xml'] + $r, $r['status'] === 'xml' ? 200 : 422);
});

/**
 * POST /v1/xml/periodo {emitente, mes: "AAAA-MM"} — pacote para o contador: ZIP (base64) com os XML
 * AUTORIZADOS em produção (NF-e 55 e NFC-e 65) emitidos no mês + eventos (cancelamento/CC-e) deles.
 * O mês vem da própria chave (posições 3-6 = AAMM). Homologação (tpAmb 2) fica de fora.
 */
$router->add('POST', '/v1/xml/periodo', function (Request $req) use ($root) {
    $cnpj = preg_replace('/\D/', '', (string) ($req->body['emitente'] ?? ''));
    $mes = (string) ($req->body['mes'] ?? '');
    if ($cnpj === '' || !preg_match('/^(\d{4})-(\d{2})$/', $mes, $m)) {
        Response::erro('Informe "emitente" (CNPJ) e "mes" no formato AAAA-MM.', 400);
    }
    if (!ApiKeys::podeEmitir($req->caller, $cnpj)) {
        Response::erro('Sua chave não tem permissão para este emitente.', 403);
    }
    $aamm = substr($m[1], 2, 2) . $m[2];
    $base = "{$root}/storage/xml/{$cnpj}";
    $lista = [];
    $chaves = [];
    foreach (glob("{$base}/autorizado/*.xml") ?: [] as $arq) {
        $chave = basename($arq, '.xml');
        if (strlen($chave) !== 44 || substr($chave, 2, 4) !== $aamm) continue;
        $xml = (string) file_get_contents($arq);
        if (!str_contains($xml, '<tpAmb>1</tpAmb>')) continue; // só produção
        $modelo = substr($chave, 20, 2);
        $pasta = $modelo === '65' ? 'NFC-e' : 'NF-e';
        $lista[] = ['arquivo' => $arq, 'nome' => "{$pasta}/autorizadas/{$chave}.xml", 'tipo' => 'autorizada',
            'modelo' => $modelo, 'serie' => (int) substr($chave, 22, 3), 'numero' => (int) substr($chave, 25, 9), 'chave' => $chave];
        $chaves[$chave] = $pasta;
    }
    foreach (glob("{$base}/eventos/*.xml") ?: [] as $arq) {
        $nome = basename($arq, '.xml');
        $chave = substr($nome, 0, 44);
        if (!isset($chaves[$chave])) continue;
        $tipo = str_contains($nome, '-canc') ? 'cancelamento' : (str_contains($nome, '-cce') ? 'carta_correcao' : 'evento');
        $lista[] = ['arquivo' => $arq, 'nome' => "{$chaves[$chave]}/eventos/{$nome}.xml", 'tipo' => $tipo,
            'modelo' => substr($chave, 20, 2), 'serie' => (int) substr($chave, 22, 3), 'numero' => (int) substr($chave, 25, 9), 'chave' => $chave];
    }
    // Inutilizações (homologadas, produção) feitas no mês: vão no pacote do mês em que a SEFAZ registrou.
    foreach (glob("{$base}/eventos/inut-*.xml") ?: [] as $arq) {
        $xml = (string) file_get_contents($arq);
        if (!str_contains($xml, '<tpAmb>1</tpAmb>') || !preg_match('#<cStat>102</cStat>#', $xml)) continue;
        if (!preg_match('#<dhRecbto>(\d{4})-(\d{2})#', $xml, $d) || "{$d[1]}-{$d[2]}" !== $mes) continue;
        preg_match('#<mod>(\d+)</mod>#', $xml, $mo);
        preg_match('#<serie>(\d+)</serie>#', $xml, $se);
        preg_match('#<nNFIni>(\d+)</nNFIni>#', $xml, $ni);
        preg_match('#<nNFFin>(\d+)</nNFFin>#', $xml, $nf);
        $modelo = $mo[1] ?? '65';
        $pasta = $modelo === '65' ? 'NFC-e' : 'NF-e';
        $ini = (int) ($ni[1] ?? 0); $fim = (int) ($nf[1] ?? $ini);
        $faixa = $ini === $fim ? "{$ini}" : "{$ini} a {$fim}";
        $lista[] = ['arquivo' => $arq, 'nome' => "{$pasta}/inutilizadas/{$pasta} {$faixa} inutilizada.xml", 'tipo' => 'inutilizacao',
            'modelo' => $modelo, 'serie' => (int) ($se[1] ?? 1), 'numero' => $ini, 'numero_final' => $fim, 'chave' => ''];
    }

    usort($lista, fn ($a, $b) => [$a['modelo'], $a['serie'], $a['numero'], $a['tipo']] <=> [$b['modelo'], $b['serie'], $b['numero'], $b['tipo']]);

    $tmp = tempnam(sys_get_temp_dir(), 'xmlzip');
    $zip = new ZipArchive();
    $zip->open($tmp, ZipArchive::OVERWRITE);
    foreach ($lista as $l) $zip->addFile($l['arquivo'], $l['nome']);
    if (!$lista) $zip->addFromString('LEIA-ME.txt', "Nenhum XML autorizado em {$mes}.");
    $zip->close();
    $b64 = base64_encode((string) file_get_contents($tmp));
    @unlink($tmp);
    Response::ok([
        'mes' => $mes,
        'zip_base64' => $b64,
        'arquivos' => array_map(fn ($l) => array_diff_key($l, ['arquivo' => 1]), $lista),
    ]);
});

$router->add('GET', '/health', function () {
    Response::ok(['servico' => 'emissor-fiscal', 'versao' => '1.0']);
}, protected: false);

// ---------------- Admin: cadastro de emitentes (chave admin) ----------------
$exigirAdmin = static function (Request $req): void {
    if (empty($req->caller['admin'])) {
        Response::erro('Requer chave de API com permissão de admin.', 403);
    }
};
$admin = static fn (): EmitenteAdminService => new EmitenteAdminService(dirname(__DIR__));

$router->add('POST', '/v1/admin/emitentes', function (Request $req) use ($exigirAdmin, $admin) {
    $exigirAdmin($req);
    // seguranca: so cadastra/atualiza empresa da propria chave admin (empresa nova passa a ser dela)
    $cnpjAdm = preg_replace('/\D/', '', (string) ($req->body['cnpj'] ?? ''));
    $existia = $admin()->existe($cnpjAdm);
    if (!ApiKeys::podeAdministrar($req->caller, $cnpjAdm, $existia)) {
        Response::erro('Esta chave não administra este emitente.', 403);
    }
    // procurador da NFS-e: tem de ser um cadastrado por esta mesma chave admin
    $proc = preg_replace('/\D/', '', (string) ($req->body['nfse_procurador'] ?? ''));
    if ($proc !== '' && !(new Procuradores(dirname(__DIR__)))->daChave($proc, (string) $req->caller['nome'])) {
        Response::erro('Procurador da NFS-e não cadastrado por esta chave.', 403);
    }
    $cert = $req->body['certificado_base64'] ?? null;
    $r = $admin()->registrar($req->body, is_string($cert) ? $cert : null);
    if (!$existia) {
        $admin()->liberarChave($cnpjAdm, (string) $req->caller['nome']);
    }
    Response::ok(['emitente' => $r]);
});

/**
 * POST /v1/admin/procuradores {documento, certificado_base64, cert_password}: certificado de quem emite
 * NFS-e Nacional em nome dos clientes por procuração eletrônica (contabilidade). Fica da chave que cadastrou.
 */
$router->add('POST', '/v1/admin/procuradores', function (Request $req) use ($exigirAdmin) {
    $exigirAdmin($req);
    try {
        $r = (new Procuradores(dirname(__DIR__)))->registrar(
            (string) ($req->body['documento'] ?? ''),
            (string) ($req->body['certificado_base64'] ?? ''),
            (string) ($req->body['cert_password'] ?? ''),
            (string) $req->caller['nome']
        );
    } catch (\DomainException $e) {
        Response::erro($e->getMessage(), 403);
    }
    Response::ok(['procurador' => $r]);
});

$router->add('GET', '/v1/admin/emitentes', function (Request $req) use ($exigirAdmin, $admin) {
    $exigirAdmin($req);
    $doCaller = array_values(array_filter($admin()->listar(), fn ($e) => ApiKeys::podeEmitir($req->caller, (string) $e['cnpj'])));
    Response::ok(['emitentes' => $doCaller]);
});

$router->add('POST', '/v1/admin/emitentes/remover', function (Request $req) use ($exigirAdmin, $admin) {
    $exigirAdmin($req);
    if (!ApiKeys::podeEmitir($req->caller, (string) ($req->body['cnpj'] ?? ''))) {
        Response::erro('Esta chave não administra este emitente.', 403);
    }
    $admin()->remover((string) ($req->body['cnpj'] ?? ''));
    Response::ok();
});

$router->add('POST', '/v1/nfe/status', function (Request $req) use ($nfeDoEmitente) {
    Response::ok(['sefaz' => $nfeDoEmitente($req)->statusServico()]);
});

$router->add('POST', '/v1/nfe/emitir', function (Request $req) use ($nfeDoEmitente) {
    $resultado = $nfeDoEmitente($req)->emitir($req->body);
    $ok = $resultado['status'] === 'autorizado';
    Response::json(['ok' => $ok] + $resultado, $ok ? 200 : 422);
});

$router->add('POST', '/v1/nfe/consultar', function (Request $req) use ($nfeDoEmitente) {
    $chave = (string) ($req->body['chave'] ?? '');
    if (strlen($chave) !== 44) {
        Response::erro('chave de acesso inválida (44 dígitos).', 400);
    }
    Response::ok($nfeDoEmitente($req)->consultar($chave));
});

// NF-e que ficou pendente (SEFAZ sem resposta): consulta e, se autorizada, guarda o XML autorizado. (23/12/2026)
$router->add('POST', '/v1/nfe/sincronizar', function (Request $req) use ($nfeDoEmitente) {
    $chave = (string) ($req->body['chave'] ?? '');
    if (strlen($chave) !== 44) {
        Response::erro('chave de acesso inválida (44 dígitos).', 400);
    }
    Response::ok($nfeDoEmitente($req)->sincronizar($chave));
});

// Chave/número que o emissor reservou para uma referência (id do pedido/devolução) antes de enviar à SEFAZ.
$router->add('POST', '/v1/nfe/referencia', function (Request $req) use ($nfeDoEmitente) {
    $r = $nfeDoEmitente($req)->porReferencia((string) ($req->body['referencia'] ?? ''));
    Response::ok(['encontrada' => $r !== null] + ($r ?? []));
});

$router->add('POST', '/v1/nfe/inutilizar', function (Request $req) use ($nfeDoEmitente) {
    $b = $req->body;
    $r = $nfeDoEmitente($req)->inutilizar(
        (int) ($b['serie'] ?? 1),
        (int) ($b['numero_inicial'] ?? 0),
        (int) ($b['numero_final'] ?? ($b['numero_inicial'] ?? 0)),
        (string) ($b['justificativa'] ?? '')
    );
    Response::json(['ok' => $r['status'] === 'inutilizado'] + $r);
});

$router->add('POST', '/v1/nfe/cancelar', function (Request $req) use ($nfeDoEmitente) {
    $r = $nfeDoEmitente($req)->cancelar(
        (string) ($req->body['chave'] ?? ''),
        (string) ($req->body['protocolo'] ?? ''),
        (string) ($req->body['justificativa'] ?? '')
    );
    Response::json(['ok' => $r['status'] === 'cancelado'] + $r);
});

$router->add('POST', '/v1/nfe/carta-correcao', function (Request $req) use ($nfeDoEmitente) {
    $r = $nfeDoEmitente($req)->cartaCorrecao(
        (string) ($req->body['chave'] ?? ''),
        (string) ($req->body['correcao'] ?? ''),
        (int) ($req->body['sequencia'] ?? 1)
    );
    Response::json(['ok' => $r['status'] === 'registrada'] + $r);
});

$router->add('POST', '/v1/nfe/danfe', function (Request $req) use ($nfeDoEmitente) {
    $chave = (string) ($req->body['chave'] ?? '');
    if (strlen($chave) !== 44) {
        Response::erro('chave de acesso inválida (44 dígitos).', 400);
    }
    Response::ok($nfeDoEmitente($req)->danfe($chave));
});

// ---------------- NFC-e (modelo 65) ----------------

$router->add('POST', '/v1/nfce/status', function (Request $req) use ($nfceDoEmitente) {
    Response::ok(['sefaz' => $nfceDoEmitente($req)->statusServico()]);
});

$router->add('POST', '/v1/nfce/emitir', function (Request $req) use ($nfceDoEmitente) {
    $r = $nfceDoEmitente($req)->emitir($req->body);
    $ok = $r['status'] === 'autorizado';
    Response::json(['ok' => $ok] + $r, $ok ? 200 : 422);
});

$router->add('POST', '/v1/nfce/consultar', function (Request $req) use ($nfceDoEmitente) {
    $chave = (string) ($req->body['chave'] ?? '');
    if (strlen($chave) !== 44) {
        Response::erro('chave de acesso inválida (44 dígitos).', 400);
    }
    Response::ok($nfceDoEmitente($req)->consultar($chave));
});

// Nota que ficou pendente (SEFAZ sem resposta): consulta e, se autorizada, guarda o XML autorizado.
$router->add('POST', '/v1/nfce/sincronizar', function (Request $req) use ($nfceDoEmitente) {
    $chave = (string) ($req->body['chave'] ?? '');
    if (strlen($chave) !== 44) {
        Response::erro('chave de acesso inválida (44 dígitos).', 400);
    }
    Response::ok($nfceDoEmitente($req)->sincronizar($chave));
});

// NFC-e emitida em contingência offline: transmite à SEFAZ.
$router->add('POST', '/v1/nfce/transmitir', function (Request $req) use ($nfceDoEmitente) {
    $chave = (string) ($req->body['chave'] ?? '');
    if (strlen($chave) !== 44) {
        Response::erro('chave de acesso inválida (44 dígitos).', 400);
    }
    Response::ok($nfceDoEmitente($req)->transmitir($chave));
});

// Chave/número que o emissor reservou para uma referência (id da venda) antes de enviar à SEFAZ.
$router->add('POST', '/v1/nfce/referencia', function (Request $req) use ($nfceDoEmitente) {
    $r = $nfceDoEmitente($req)->porReferencia((string) ($req->body['referencia'] ?? ''));
    Response::ok(['encontrada' => $r !== null] + ($r ?? []));
});

$router->add('POST', '/v1/nfce/inutilizar', function (Request $req) use ($nfceDoEmitente) {
    $b = $req->body;
    $r = $nfceDoEmitente($req)->inutilizar(
        (int) ($b['serie'] ?? 1),
        (int) ($b['numero_inicial'] ?? 0),
        (int) ($b['numero_final'] ?? ($b['numero_inicial'] ?? 0)),
        (string) ($b['justificativa'] ?? '')
    );
    Response::json(['ok' => $r['status'] === 'inutilizado'] + $r);
});

$router->add('POST', '/v1/nfce/cancelar', function (Request $req) use ($nfceDoEmitente) {
    $r = $nfceDoEmitente($req)->cancelar(
        (string) ($req->body['chave'] ?? ''),
        (string) ($req->body['protocolo'] ?? ''),
        (string) ($req->body['justificativa'] ?? '')
    );
    Response::json(['ok' => $r['status'] === 'cancelado'] + $r);
});

$router->add('POST', '/v1/nfce/danfce', function (Request $req) use ($nfceDoEmitente) {
    $chave = (string) ($req->body['chave'] ?? '');
    if (strlen($chave) !== 44) {
        Response::erro('chave de acesso inválida (44 dígitos).', 400);
    }
    Response::ok($nfceDoEmitente($req)->danfce($chave));
});

// Substituir NFC-e por NF-e (cancela a NFC-e e emite NF-e com os mesmos itens)
$router->add('POST', '/v1/nfe/substituir-nfce', function (Request $req) use ($root, $emitentes, $store, $contador) {
    $cnpj = (string) ($req->body['emitente'] ?? '');
    if ($cnpj === '') {
        throw new InvalidArgumentException('Campo "emitente" (CNPJ) é obrigatório.');
    }
    if (!ApiKeys::podeEmitir($req->caller, $cnpj)) {
        Response::erro('Sua chave não tem permissão para emitir por este emitente.', 403);
    }
    $emitSub = $emitentes->buscar($cnpj);
    $svc = new SubstituicaoNFCe($root, $emitSub, $emitSub->ambienteEfetivo(Config::ambiente()), $store, $contador);
    $r = $svc->executar($req->body);
    Response::json($r, !empty($r['ok']) ? 200 : 422);
});

// ---------------- CT-e (modelo 57) ----------------

$router->add('POST', '/v1/cte/status', function (Request $req) use ($cteDoEmitente) {
    Response::ok(['sefaz' => $cteDoEmitente($req)->statusServico()]);
});
$router->add('POST', '/v1/cte/emitir', function (Request $req) use ($cteDoEmitente) {
    $r = $cteDoEmitente($req)->emitir($req->body);
    Response::json(['ok' => $r['status'] === 'autorizado'] + $r, $r['status'] === 'autorizado' ? 200 : 422);
});
$router->add('POST', '/v1/cte/consultar', function (Request $req) use ($cteDoEmitente) {
    Response::ok($cteDoEmitente($req)->consultar((string) ($req->body['chave'] ?? '')));
});
$router->add('POST', '/v1/cte/cancelar', function (Request $req) use ($cteDoEmitente) {
    $r = $cteDoEmitente($req)->cancelar((string) ($req->body['chave'] ?? ''),
        (string) ($req->body['protocolo'] ?? ''), (string) ($req->body['justificativa'] ?? ''));
    Response::json(['ok' => $r['status'] === 'cancelado'] + $r);
});
$router->add('POST', '/v1/cte/dacte', function (Request $req) use ($cteDoEmitente) {
    Response::ok($cteDoEmitente($req)->dacte((string) ($req->body['chave'] ?? '')));
});

// ---------------- MDF-e (modelo 58) ----------------

$router->add('POST', '/v1/mdfe/status', function (Request $req) use ($mdfeDoEmitente) {
    Response::ok(['sefaz' => $mdfeDoEmitente($req)->statusServico()]);
});
$router->add('POST', '/v1/mdfe/emitir', function (Request $req) use ($mdfeDoEmitente) {
    $r = $mdfeDoEmitente($req)->emitir($req->body);
    Response::json(['ok' => $r['status'] === 'autorizado'] + $r, $r['status'] === 'autorizado' ? 200 : 422);
});
$router->add('POST', '/v1/mdfe/consultar', function (Request $req) use ($mdfeDoEmitente) {
    Response::ok($mdfeDoEmitente($req)->consultar((string) ($req->body['chave'] ?? '')));
});
$router->add('POST', '/v1/mdfe/cancelar', function (Request $req) use ($mdfeDoEmitente) {
    $r = $mdfeDoEmitente($req)->cancelar((string) ($req->body['chave'] ?? ''),
        (string) ($req->body['protocolo'] ?? ''), (string) ($req->body['justificativa'] ?? ''));
    Response::json(['ok' => $r['status'] === 'cancelado'] + $r);
});
$router->add('POST', '/v1/mdfe/encerrar', function (Request $req) use ($mdfeDoEmitente) {
    $r = $mdfeDoEmitente($req)->encerrar((string) ($req->body['chave'] ?? ''),
        (string) ($req->body['protocolo'] ?? ''), (string) ($req->body['municipio_cod'] ?? ''),
        (string) ($req->body['uf'] ?? ''));
    Response::json(['ok' => $r['status'] === 'encerrado'] + $r);
});
$router->add('POST', '/v1/mdfe/damdfe', function (Request $req) use ($mdfeDoEmitente) {
    Response::ok($mdfeDoEmitente($req)->damdfe((string) ($req->body['chave'] ?? '')));
});

// ---------------- NFS-e (Padrão Nacional + adaptadores por provedor) ----------------

$router->add('POST', '/v1/nfse/emitir', function (Request $req) use ($nfseDoEmitente) {
    $r = $nfseDoEmitente($req)->emitir($req->body);
    $ok = $r['status'] === 'autorizado';
    Response::json(['ok' => $ok] + $r, $ok ? 200 : 422);
});

$router->add('POST', '/v1/nfse/consultar', function (Request $req) use ($nfseDoEmitente) {
    $chave = (string) ($req->body['chave'] ?? '');
    if ($chave === '') {
        Response::erro('Campo "chave" (identificador da NFS-e) é obrigatório.', 400);
    }
    Response::ok($nfseDoEmitente($req)->consultar($chave, (string) ($req->body['municipio'] ?? '')));
});

$router->add('POST', '/v1/nfse/danfse', function (Request $req) use ($nfseDoEmitente) {
    $chave = (string) ($req->body['chave'] ?? '');
    if ($chave === '') {
        Response::erro('Campo "chave" é obrigatório.', 400);
    }
    Response::ok($nfseDoEmitente($req)->danfse($chave, (string) ($req->body['municipio'] ?? ''), (string) ($req->body['layout'] ?? '')));
});

$router->add('POST', '/v1/nfse/cancelar', function (Request $req) use ($nfseDoEmitente) {
    $chave = (string) ($req->body['chave'] ?? '');
    $numero = (string) ($req->body['numero'] ?? '');
    if ($chave === '' && $numero === '') {
        Response::erro('Informe "chave" (Padrão Nacional) ou "numero" (IPM) da NFS-e.', 400);
    }
    $r = $nfseDoEmitente($req)->cancelar(
        $chave !== '' ? $chave : $numero,
        (string) ($req->body['justificativa'] ?? ''),
        (string) ($req->body['municipio'] ?? ''),
        array_filter([
            'codigo_motivo' => $req->body['codigo_motivo'] ?? null, // nacional: 1 erro, 2 não prestado, 9 outros
            'numero'        => $numero,
            'serie'         => $req->body['serie'] ?? null,
        ], fn ($v) => $v !== null && $v !== '')
    );
    $ok = ($r['status'] ?? '') === 'cancelado';
    Response::json(['ok' => $ok] + $r, $ok ? 200 : 422);
});

$router->dispatch($req);
