<?php

declare(strict_types=1);

namespace App\Support;

/**
 * Representa uma empresa emitente (um CNPJ, um certificado, sua numeração).
 * O motor guarda vários destes — a requisição escolhe qual usar.
 */
final class Emitente
{
    public function __construct(
        public readonly string $cnpj,
        public readonly string $razao,
        public readonly string $fantasia,
        public readonly string $ie,
        public readonly string $im,
        public readonly int $crt,
        public readonly string $uf,
        public readonly string $cMun,
        public readonly string $xMun,
        public readonly string $xLgr,
        public readonly string $nro,
        public readonly string $xBairro,
        public readonly string $cep,
        public readonly string $fone,
        public readonly string $certPath,
        public readonly string $certPassword,
        public readonly int $nfeSerie,
        public readonly int $nfceSerie,
        public readonly int $cteSerie,
        public readonly int $mdfeSerie,
        public readonly string $cscId,
        public readonly string $csc,
        public readonly string $respTecCnpj,
        public readonly string $respTecContato,
        public readonly string $respTecEmail,
        public readonly string $respTecFone,
        // NFS-e: provider explícito e credenciais municipais (ex.: IPM login/senha)
        public readonly string $nfseProvider,
        public readonly string $nfseSenha,
        public readonly string $municipioTom,
        public readonly string $ipmSubdominio,
        // Ambiente POR EMITENTE (1=produção, 2=homologação); 0 = usa o FISCAL_AMBIENTE global.
        // Permite virar um emitente pra produção sem afetar os demais do motor.
        public readonly int $ambiente = 0,
        // NFS-e Nacional por procuração: CPF/CNPJ do procurador (contabilidade) cujo certificado assina
        // a DPS e faz o mTLS (ver Support/Procuradores). Vazio = certificado do próprio emitente.
        public readonly string $nfseProcurador = '',
        // DANFE/DANFCE com o nome fantasia em destaque e a razão social abaixo (opcional, por emitente).
        public readonly bool $danfeFantasia = false,
        // NFS-e Nacional: leiaute da DPS em produção ('1.02' = NT 009, endpoint v2). Vazio = 1.00, o de sempre.
        public readonly string $nfseLeiaute = '',
        // Inscrição municipal que vai na DPS nacional (só para município com cadastro no CNC). Vazio = não vai.
        public readonly string $nfseIm = '',
    ) {}

    /** Ambiente efetivo deste emitente (o próprio, ou o global quando não definido). */
    public function ambienteEfetivo(int $global): int
    {
        return in_array($this->ambiente, [1, 2], true) ? $this->ambiente : $global;
    }

    public static function fromArray(array $d): self
    {
        $req = static function (string $k) use ($d): string {
            if (!isset($d[$k]) || $d[$k] === '') {
                throw new \InvalidArgumentException("Emitente: campo obrigatório '{$k}' ausente.");
            }
            return (string) $d[$k];
        };

        return new self(
            cnpj:         preg_replace('/\D/', '', $req('cnpj')),
            razao:        $req('razao'),
            fantasia:     (string) ($d['fantasia'] ?? ''),
            ie:           (string) ($d['ie'] ?? 'ISENTO'),
            im:           (string) ($d['im'] ?? ''),
            crt:          (int) ($d['crt'] ?? 1),
            uf:           $req('uf'),
            cMun:         $req('municipio_cod'),
            xMun:         $req('municipio_nome'),
            xLgr:         $req('logradouro'),
            nro:          (string) ($d['numero'] ?? 'S/N'),
            xBairro:      $req('bairro'),
            cep:          preg_replace('/\D/', '', (string) ($d['cep'] ?? '')),
            fone:         preg_replace('/\D/', '', (string) ($d['fone'] ?? '')),
            certPath:     $req('cert_path'),
            certPassword: (string) ($d['cert_password'] ?? ''),
            nfeSerie:     (int) ($d['nfe_serie'] ?? 1),
            nfceSerie:    (int) ($d['nfce_serie'] ?? 1),
            cteSerie:     (int) ($d['cte_serie'] ?? 1),
            mdfeSerie:    (int) ($d['mdfe_serie'] ?? 1),
            cscId:        (string) ($d['csc_id'] ?? ''),
            csc:          (string) ($d['csc'] ?? ''),
            // Responsável técnico (empresa do software). Fallback: o próprio emitente.
            respTecCnpj:    preg_replace('/\D/', '', (string) ($d['resp_tec_cnpj'] ?? ($d['cnpj'] ?? ''))),
            respTecContato: (string) ($d['resp_tec_contato'] ?? ($d['razao'] ?? 'Responsavel Tecnico')),
            respTecEmail:   (string) ($d['resp_tec_email'] ?? 'contato@example.com'),
            respTecFone:    preg_replace('/\D/', '', (string) ($d['resp_tec_fone'] ?? ($d['fone'] ?? ''))),
            nfseProvider:   (string) ($d['nfse_provider'] ?? ''),
            nfseSenha:      (string) ($d['nfse_senha'] ?? ''),
            municipioTom:   preg_replace('/\D/', '', (string) ($d['municipio_tom'] ?? '')),
            ipmSubdominio:  (string) ($d['ipm_subdominio'] ?? ''),
            ambiente:       (int) ($d['ambiente'] ?? 0),
            nfseProcurador: preg_replace('/\D/', '', (string) ($d['nfse_procurador'] ?? '')),
            danfeFantasia:  !empty($d['danfe_fantasia']),
            nfseLeiaute:    (string) ($d['nfse_leiaute'] ?? ''),
            nfseIm:         (string) ($d['nfse_im'] ?? ''),
        );
    }

    /** Config no formato que o NFePHP Tools espera. A versão do layout varia por
     *  documento (NF-e/NFC-e/CT-e = 4.00; MDF-e = 3.00). */
    public function nfephpConfig(int $ambiente, string $versao = '4.00'): string
    {
        return json_encode([
            'atualizacao' => date('Y-m-d H:i:s'),
            'tpAmb'       => $ambiente,
            'razaosocial' => $this->razao,
            'siglaUF'     => $this->uf,
            'cnpj'        => $this->cnpj,
            'schemes'     => 'PL_010_V1.30', // NT 2025.002 (Reforma Tributária) — IBS/CBS opcional no XSD
            'versao'      => $versao,
            'tokenIBPT'   => '',
            'CSC'         => $this->csc,
            'CSCid'       => $this->cscId,
        ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    }

    /** Formato consumido pelo NFeBuilder. */
    public function paraBuilder(): array
    {
        return [
            'CNPJ' => $this->cnpj, 'xNome' => $this->razao, 'xFant' => $this->fantasia,
            'IE' => $this->ie, 'IM' => $this->im, 'CRT' => $this->crt, 'UF' => $this->uf,
            'cMun' => $this->cMun, 'xMun' => $this->xMun, 'xLgr' => $this->xLgr,
            'nro' => $this->nro, 'xBairro' => $this->xBairro, 'CEP' => $this->cep,
            'fone' => $this->fone,
            'respTec' => [
                'CNPJ'     => $this->respTecCnpj,
                'xContato' => $this->respTecContato,
                'email'    => $this->respTecEmail,
                'fone'     => $this->respTecFone,
            ],
        ];
    }
}
