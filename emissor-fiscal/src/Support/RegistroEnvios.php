<?php

declare(strict_types=1);

namespace App\Support;

/**
 * Registro de tudo o que o emissor manda para a SEFAZ e para a prefeitura (23/12/2026).
 *
 * Grava o XML exatamente como vai sair ANTES do envio e a resposta (ou o erro) DEPOIS.
 * Motivo: em outubro/2026, 14 NFC-e foram autorizadas sem a resposta chegar e o XML se perdeu.
 *
 * Layout: storage/envios/<cnpj>/<AAAA>/<MM>/<DD>/<hhmmss-micro>-<rotulo>-{enviado|resposta|sem-resposta}.<ext>
 * Guardado por 5 anos: a limpeza diária fica em /etc/cron.d/emissor-envios-limpeza.
 * Entra no backup diário fora do servidor (/root/emissor-backup-fora.sh leva a pasta inteira).
 */
final class RegistroEnvios
{
    private static ?string $root = null;
    private static string $cnpj = 'sem-cnpj';

    public static function configurar(string $root, string $cnpj): void
    {
        self::$root = $root;
        self::$cnpj = preg_replace('/\D/', '', $cnpj) ?: 'sem-cnpj';
    }

    /** Antes do envio. Se não conseguir gravar, lança: a nota NÃO deve sair sem registro. */
    public static function enviado(string $rotulo, string $conteudo): void
    {
        self::gravar("{$rotulo}-enviado", $conteudo, true);
    }

    /** Pedido que a biblioteca monta por dentro (eventos): gravado logo depois, sem travar o fluxo. */
    public static function pedido(string $rotulo, string $conteudo): void
    {
        if ($conteudo !== '') {
            self::gravar("{$rotulo}-enviado", $conteudo, false);
        }
    }

    /** Depois do envio. Falha ao gravar não derruba a resposta (ela também fica no store da nota). */
    public static function resposta(string $rotulo, string $conteudo): void
    {
        self::gravar("{$rotulo}-resposta", $conteudo, false);
    }

    public static function semResposta(string $rotulo, \Throwable $e): void
    {
        self::gravar("{$rotulo}-sem-resposta", get_class($e) . ': ' . $e->getMessage(), false, 'txt');
    }

    private static function gravar(string $rotulo, string $conteudo, bool $obrigatorio, string $ext = 'xml'): void
    {
        if (self::$root === null) {
            if ($obrigatorio) {
                throw new \RuntimeException('Registro de envios não configurado: a nota NÃO foi enviada.');
            }
            return;
        }
        $rotulo = preg_replace('/[^A-Za-z0-9_-]/', '', $rotulo);
        $agora = new \DateTimeImmutable('now', new \DateTimeZone('America/Sao_Paulo'));
        $dir = self::$root . '/storage/envios/' . self::$cnpj . '/' . $agora->format('Y/m/d');
        $arq = $dir . '/' . $agora->format('His-u') . "-{$rotulo}.{$ext}";
        $ok = (is_dir($dir) || @mkdir($dir, 0770, true) || is_dir($dir))
            && @file_put_contents($arq, $conteudo, LOCK_EX) === strlen($conteudo);
        if (!$ok) {
            error_log("[envios] não gravou {$arq}");
            if ($obrigatorio) {
                throw new \RuntimeException('Não foi possível gravar o registro do envio: a nota NÃO foi enviada.');
            }
        }
    }
}
